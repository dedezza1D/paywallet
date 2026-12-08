package br.com.paywallet.demo;

import java.security.SecureRandom;
import java.util.Base64;
import java.util.HexFormat;
import java.util.function.Predicate;

import br.com.paywallet.auth.TransactionPinService;
import br.com.paywallet.user.Documents;

/** Made-up but well-formed data for demo accounts. */
final class DemoIdentity {

    private static final SecureRandom RANDOM = new SecureRandom();

    private DemoIdentity() {
    }

    static String cpf() {
        return document(9, Documents::isValidCpf);
    }

    static String cnpj() {
        return document(12, Documents::isValidCnpj);
    }

    static String pin() {
        String pin;
        do {
            pin = digits(6);
        } while (TransactionPinService.isTrivial(pin));
        return pin;
    }

    static String password() {
        byte[] bytes = new byte[12];
        RANDOM.nextBytes(bytes);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    }

    static String hex(int bytes) {
        byte[] value = new byte[bytes];
        RANDOM.nextBytes(value);
        return HexFormat.of().formatHex(value);
    }

    // Only one pair of check digits fits a base, so trying all hundred reuses the validation instead of repeating
    // its arithmetic.
    private static String document(int baseDigits, Predicate<String> valid) {
        while (true) {
            String base = digits(baseDigits);
            for (int check = 0; check < 100; check++) {
                String candidate = base + "%02d".formatted(check);
                if (valid.test(candidate)) {
                    return candidate;
                }
            }
        }
    }

    private static String digits(int count) {
        var digits = new StringBuilder(count);
        for (int i = 0; i < count; i++) {
            digits.append(RANDOM.nextInt(10));
        }
        return digits.toString();
    }
}
