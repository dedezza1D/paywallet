package br.com.paywallet.feed;

/** Keeps some payers off the public feed: their transfers are recorded as private whatever they chose. */
public interface PublicFeedPolicy {

    boolean mayPublish(Long payerId);
}
