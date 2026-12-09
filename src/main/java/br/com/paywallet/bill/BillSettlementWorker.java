package br.com.paywallet.bill;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.List;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataAccessException;
import org.springframework.data.domain.PageRequest;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

import br.com.paywallet.bill.BillGateway.BillOrder;
import br.com.paywallet.hotdata.BalanceCache;
import br.com.paywallet.hotdata.DailyLimitService;
import br.com.paywallet.ledger.AccountType;
import br.com.paywallet.ledger.LedgerService.Leg;
import br.com.paywallet.ledger.LedgerService.PostCommand;
import br.com.paywallet.ledger.LedgerService;
import br.com.paywallet.ledger.LedgerTransactionType;
import br.com.paywallet.observability.PartnerCalls;
import br.com.paywallet.user.UserService;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;

/**
 * Settles pending bill payments with the banking partner. Accepted payments are confirmed with the bank
 * authentication code. A refusal is checked with the partner before anything is reversed: only a payment the
 * partner rejected, or one it never received, is reversed and its daily limit released. When the partner is
 * unreachable or the outcome is still unclear, the payment stays pending and is retried on the next run.
 */
@Component
class BillSettlementWorker {

    private static final Logger log = LoggerFactory.getLogger(BillSettlementWorker.class);
    private static final int BATCH_SIZE = 20;

    private final BillPaymentRepository payments;
    private final BillGateway gateway;
    private final PartnerCalls partners;
    private final LedgerService ledger;
    private final UserService users;
    private final DailyLimitService limits;
    private final BalanceCache balanceCache;
    private final TransactionTemplate transactions;
    private final Duration unresolvedAfter;
    private final Clock clock;

    BillSettlementWorker(BillPaymentRepository payments, BillGateway gateway, PartnerCalls partners,
                         LedgerService ledger, UserService users, DailyLimitService limits, BalanceCache balanceCache,
                         TransactionTemplate transactions,
                         @Value("${app.bill.unresolved-after}") Duration unresolvedAfter, MeterRegistry meters,
                         Clock clock) {
        this.payments = payments;
        this.gateway = gateway;
        this.partners = partners;
        this.ledger = ledger;
        this.users = users;
        this.limits = limits;
        this.balanceCache = balanceCache;
        this.transactions = transactions;
        this.unresolvedAfter = unresolvedAfter;
        this.clock = clock;
        Gauge.builder("paywallet.bill.unresolved", () -> payments.countByStatusAndCreatedAtBefore(
                        BillPayment.Status.PENDING, clock.instant().minus(unresolvedAfter)))
                .description("Pending bill payments older than app.bill.unresolved-after, waiting for a manual check")
                .register(meters);
    }

    @Scheduled(fixedDelayString = "${app.bill.settlement-interval}")
    public void settle() {
        transactions.executeWithoutResult(status ->
                payments.lockPending(PageRequest.of(0, BATCH_SIZE)).forEach(this::submit));
    }

    private void submit(BillPayment payment) {
        var payer = users.get(payment.getPayerUserId());
        BillGateway.PaymentResult result;
        try {
            var order = new BillOrder(payment.getId().toString(), payment.getBarcode(), payment.getAmount(),
                    payer.getFullName(), payer.getDocument());
            result = partners.call("banking-partner", "bill-payment", () -> gateway.pay(order));
        } catch (RuntimeException e) {
            log.warn("Bill payment {} not submitted, will retry: {}", payment.getId(), e.getMessage());
            retryLater(payment, e.getMessage());
            return;
        }

        if (result.accepted()) {
            payment.confirm(result.authenticationCode(), clock.instant());
            return;
        }
        // A resubmission after a lost answer is refused, yet only the partner knows whether the first one settled.
        BillGateway.Settlement settlement;
        try {
            settlement = partners.call("banking-partner", "bill-settlement",
                    () -> gateway.settlementOf(payment.getId().toString()));
        } catch (RuntimeException e) {
            log.warn("Bill payment {} refused, status unknown, will retry: {}", payment.getId(), e.getMessage());
            retryLater(payment, e.getMessage());
            return;
        }
        switch (settlement.state()) {
            case SETTLED -> payment.confirm(settlement.authenticationCode(), clock.instant());
            case REJECTED -> reverse(payment, settlement.rejectionReason());
            case PROCESSING -> retryLater(payment, "Still processing at the partner");
            // The partner's status view can lag behind its own duplicate check.
            case NOT_FOUND -> {
                if (result.duplicate()) {
                    retryLater(payment, "Refused as a duplicate, not yet known to the partner");
                } else {
                    reverse(payment, result.rejectionReason());
                }
            }
        }
    }

    private void retryLater(BillPayment payment, String reason) {
        Instant now = clock.instant();
        Instant deadline = payment.getCreatedAt().plus(unresolvedAfter);
        if (payment.getUpdatedAt().isBefore(deadline) && !now.isBefore(deadline)) {
            log.error("Bill payment {} still unresolved after {}, needs a manual check: {}", payment.getId(),
                    unresolvedAfter, reason);
        }
        payment.recordFailedAttempt(reason, now);
    }

    private void reverse(BillPayment payment, String reason) {
        var reversal = ledger.post(new PostCommand(LedgerTransactionType.BILL_PAYMENT_REVERSAL,
                "bill-reversal:" + payment.getId(), "Bill reversal " + payment.getId(),
                List.of(Leg.debit(AccountType.BILL_SETTLEMENT_ACCOUNT_ID, payment.getAmount()),
                        Leg.credit(ledger.walletOf(payment.getPayerUserId()).getId(), payment.getAmount()))));
        payment.fail(reason, reversal.getId(), clock.instant());
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override
            public void afterCommit() {
                balanceCache.evict(payment.getPayerUserId());
                try {
                    limits.release(payment.getPayerUserId(), payment.getAmount());
                } catch (DataAccessException e) {
                    log.error("Failed to release limit for reversed bill payment {}: {}", payment.getId(),
                            e.getMessage());
                }
            }
        });
        log.info("Bill payment {} rejected ({}), amount returned to the payer", payment.getId(), reason);
    }
}
