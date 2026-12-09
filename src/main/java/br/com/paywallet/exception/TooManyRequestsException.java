package br.com.paywallet.exception;

import java.time.Duration;

public class TooManyRequestsException extends RuntimeException {

    private final Duration retryAfter;

    public TooManyRequestsException(String message, Duration retryAfter) {
        super(message);
        this.retryAfter = retryAfter;
    }

    /** For a limit that resets at a set time of day, which the message already names. */
    public TooManyRequestsException(String message) {
        this(message, null);
    }

    public Duration getRetryAfter() {
        return retryAfter;
    }
}
