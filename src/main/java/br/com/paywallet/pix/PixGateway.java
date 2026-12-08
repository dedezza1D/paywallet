package br.com.paywallet.pix;

import java.util.Optional;

/**
 * Connection to the Pix network (DICT lookups and SPI settlement). Talking to the central bank directly
 * requires being a Pix participant or going through a PSP; implementations wrap that provider.
 */
public interface PixGateway {

    Optional<ExternalAccount> lookup(String key);

    /** @throws br.com.paywallet.exception.ExternalServiceException when the network cannot be reached */
    SubmitResult submit(PixOrder order);

    /**
     * Sends back part or all of a Pix received from another institution.
     *
     * @throws br.com.paywallet.exception.ExternalServiceException when the network cannot be reached
     */
    SubmitResult submitReturn(ReturnOrder order);

    /**
     * Where a payment or return already sent stands at the network, by end-to-end id or return id.
     *
     * @throws br.com.paywallet.exception.ExternalServiceException when the network cannot be reached
     */
    Settlement settlementOf(String id);

    record ExternalAccount(String holderName, String holderDocument, String ispb, String institutionName) {
    }

    record PixOrder(String endToEndId, String key, long amountCents, String payerName, String payerDocument,
                    String description) {
    }

    record ReturnOrder(String returnId, String originalEndToEndId, long amountCents, String reason) {
    }

    record SubmitResult(boolean accepted, String rejectionReason, boolean duplicate) {

        public static SubmitResult ok() {
            return new SubmitResult(true, null, false);
        }

        public static SubmitResult rejected(String reason) {
            return new SubmitResult(false, reason, false);
        }

        /** The network already holds an order with this id; adapters map the provider's duplicate code here. */
        public static SubmitResult duplicate(String reason) {
            return new SubmitResult(false, reason, true);
        }
    }

    record Settlement(State state, String rejectionReason) {

        public enum State { NOT_FOUND, PROCESSING, SETTLED, REJECTED }

        public static Settlement notFound() {
            return new Settlement(State.NOT_FOUND, null);
        }

        public static Settlement processing() {
            return new Settlement(State.PROCESSING, null);
        }

        public static Settlement settled() {
            return new Settlement(State.SETTLED, null);
        }

        public static Settlement rejected(String reason) {
            return new Settlement(State.REJECTED, reason);
        }
    }
}
