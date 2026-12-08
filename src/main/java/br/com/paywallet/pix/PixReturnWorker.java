package br.com.paywallet.pix;

import java.time.Clock;
import java.time.Instant;
import java.util.List;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.domain.PageRequest;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

import br.com.paywallet.hotdata.BalanceCache;
import br.com.paywallet.ledger.AccountType;
import br.com.paywallet.ledger.LedgerService.Leg;
import br.com.paywallet.ledger.LedgerService.PostCommand;
import br.com.paywallet.ledger.LedgerService;
import br.com.paywallet.ledger.LedgerTransactionType;
import br.com.paywallet.merchant.ChargeService;
import br.com.paywallet.observability.PartnerCalls;
import br.com.paywallet.pix.PixGateway.ReturnOrder;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;

/**
 * Submits returns of Pix received from other institutions. Refused returns give the money back to the receiver;
 * when the PSP is unreachable the return stays pending and is retried on the next run.
 */
@Component
class PixReturnWorker {

    private static final Logger log = LoggerFactory.getLogger(PixReturnWorker.class);
    private static final int BATCH_SIZE = 20;

    private final PixReturnRepository returns;
    private final PixGateway gateway;
    private final PartnerCalls partners;
    private final LedgerService ledger;
    private final ChargeService charges;
    private final BalanceCache balanceCache;
    private final TransactionTemplate transactions;
    private final PixProperties properties;
    private final Clock clock;

    PixReturnWorker(PixReturnRepository returns, PixGateway gateway, PartnerCalls partners, LedgerService ledger,
                    ChargeService charges, BalanceCache balanceCache, TransactionTemplate transactions,
                    PixProperties properties, MeterRegistry meters, Clock clock) {
        this.returns = returns;
        this.gateway = gateway;
        this.partners = partners;
        this.ledger = ledger;
        this.charges = charges;
        this.balanceCache = balanceCache;
        this.transactions = transactions;
        this.properties = properties;
        this.clock = clock;
        Gauge.builder("paywallet.pix.unresolved", () -> returns.countByStatusAndCreatedAtBefore(
                        PixReturn.Status.PENDING, clock.instant().minus(properties.unresolvedAfter())))
                .description("Pending items older than app.pix.unresolved-after, waiting for a manual check")
                .tag("kind", "return")
                .register(meters);
    }

    @Scheduled(fixedDelayString = "${app.pix.settlement-interval}")
    public void settle() {
        transactions.executeWithoutResult(status ->
                returns.lockPending(PageRequest.of(0, BATCH_SIZE)).forEach(this::submit));
    }

    private void submit(PixReturn pixReturn) {
        PixGateway.SubmitResult result;
        try {
            var order = new ReturnOrder(pixReturn.getReturnId(), pixReturn.getOriginalEndToEndId(),
                    pixReturn.getAmount(), pixReturn.getReason().name());
            result = partners.call("pix-psp", "return", () -> gateway.submitReturn(order));
        } catch (RuntimeException e) {
            log.warn("Pix return {} not submitted, will retry: {}", pixReturn.getReturnId(), e.getMessage());
            retryLater(pixReturn, e.getMessage());
            return;
        }
        if (result.accepted()) {
            pixReturn.complete(clock.instant());
            return;
        }
        PixGateway.Settlement settlement;
        try {
            settlement = partners.call("pix-psp", "settlement", () -> gateway.settlementOf(pixReturn.getReturnId()));
        } catch (RuntimeException e) {
            log.warn("Pix return {} refused, status unknown, will retry: {}", pixReturn.getReturnId(), e.getMessage());
            retryLater(pixReturn, e.getMessage());
            return;
        }
        switch (settlement.state()) {
            case SETTLED -> pixReturn.complete(clock.instant());
            case REJECTED -> reverse(pixReturn, settlement.rejectionReason());
            case PROCESSING -> retryLater(pixReturn, "Still processing at the network");
            case NOT_FOUND -> {
                if (result.duplicate()) {
                    retryLater(pixReturn, "Refused as a duplicate, not yet known to the network");
                } else {
                    reverse(pixReturn, result.rejectionReason());
                }
            }
        }
    }

    private void retryLater(PixReturn pixReturn, String reason) {
        Instant now = clock.instant();
        Instant deadline = pixReturn.getCreatedAt().plus(properties.unresolvedAfter());
        if (pixReturn.getUpdatedAt().isBefore(deadline) && !now.isBefore(deadline)) {
            log.error("Pix return {} still unresolved after {}, needs a manual check: {}", pixReturn.getReturnId(),
                    properties.unresolvedAfter(), reason);
        }
        pixReturn.recordFailedAttempt(reason, now);
    }

    private void reverse(PixReturn pixReturn, String reason) {
        var reversal = ledger.post(new PostCommand(LedgerTransactionType.PIX_RETURN_REVERSAL,
                "pix-return-reversal:" + pixReturn.getId(), "Pix return reversal " + pixReturn.getReturnId(),
                List.of(Leg.debit(AccountType.PIX_SETTLEMENT_ACCOUNT_ID, pixReturn.getAmount()),
                        Leg.credit(ledger.walletOf(pixReturn.getRequestedBy()).getId(), pixReturn.getAmount()))));
        pixReturn.fail(reason, reversal.getId(), clock.instant());
        charges.recordPixReturn(pixReturn.getOriginalEndToEndId(), -pixReturn.getAmount());
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override
            public void afterCommit() {
                balanceCache.evict(pixReturn.getRequestedBy());
            }
        });
        log.info("Pix return {} refused ({}), amount given back to the receiver", pixReturn.getReturnId(), reason);
    }
}
