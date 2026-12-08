package br.com.paywallet.user;

/** A sign-up named the email or the document of this account; its owner is told by email. */
public record SignupOnExistingAccountEvent(Long userId, boolean emailMatched) {
}
