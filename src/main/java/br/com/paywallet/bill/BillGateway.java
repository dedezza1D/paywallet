package br.com.paywallet.bill;

import java.time.LocalDate;
import java.util.Optional;

/**
 * Access to the boleto clearing system: the CIP/NPC registry for lookups and a settling bank for payments.
 * Both require a banking partner; implementations wrap that partner's API.
 */
public interface BillGateway {

    /** @return empty when the registry does not know the bill */
    Optional<BillQuote> lookup(String barcode);

    /** @throws br.com.paywallet.exception.ExternalServiceException when the partner cannot be reached */
    PaymentResult pay(BillOrder order);

    /**
     * Where a payment already sent stands at the partner, by payment id.
     *
     * @throws br.com.paywallet.exception.ExternalServiceException when the partner cannot be reached
     */
    Settlement settlementOf(String paymentId);

    /**
     * Registry data for a bill. {@code amountDueCents} already includes interest, fines and discounts for today;
     * payments must stay within {@code minAmountCents} and {@code maxAmountCents}.
     */
    record BillQuote(String beneficiaryName, String beneficiaryDocument, LocalDate dueDate, Long nominalAmountCents,
                     long amountDueCents, long minAmountCents, long maxAmountCents, LocalDate paymentDeadline,
                     boolean alreadyPaid) {
    }

    record BillOrder(String paymentId, String barcode, long amountCents, String payerName, String payerDocument) {
    }

    record PaymentResult(boolean accepted, String authenticationCode, String rejectionReason, boolean duplicate) {

        public static PaymentResult ok(String authenticationCode) {
            return new PaymentResult(true, authenticationCode, null, false);
        }

        public static PaymentResult rejected(String reason) {
            return new PaymentResult(false, null, reason, false);
        }

        /** The partner already received this payment id; adapters map the partner's duplicate code here. */
        public static PaymentResult duplicate(String reason) {
            return new PaymentResult(false, null, reason, true);
        }
    }

    record Settlement(State state, String authenticationCode, String rejectionReason) {

        public enum State { NOT_FOUND, PROCESSING, SETTLED, REJECTED }

        public static Settlement notFound() {
            return new Settlement(State.NOT_FOUND, null, null);
        }

        public static Settlement processing() {
            return new Settlement(State.PROCESSING, null, null);
        }

        public static Settlement settled(String authenticationCode) {
            return new Settlement(State.SETTLED, authenticationCode, null);
        }

        public static Settlement rejected(String reason) {
            return new Settlement(State.REJECTED, null, reason);
        }
    }
}
