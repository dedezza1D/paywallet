package br.com.paywallet.demo;

import java.math.BigDecimal;
import java.util.List;

import br.com.paywallet.auth.AuthDtos.TokenResponse;

public final class DemoDtos {

    private DemoDtos() {
    }

    public record Credentials(String email, String password, String pin) {
    }

    public record DemoSession(TokenResponse tokens, Credentials credentials) {
    }

    public record Contact(Long id, String name, String pixKey) {
    }

    public record DemoInfo(BigDecimal initialBalance, List<Contact> contacts) {
    }
}
