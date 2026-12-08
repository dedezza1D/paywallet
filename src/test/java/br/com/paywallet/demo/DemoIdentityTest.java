package br.com.paywallet.demo;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatNoException;

import org.junit.jupiter.api.Test;

import br.com.paywallet.auth.TransactionPinService;
import br.com.paywallet.user.Documents;
import br.com.paywallet.user.PasswordPolicy;

class DemoIdentityTest {

    @Test
    void generatedDataPassesTheSameChecksAsASignUp() {
        for (int i = 0; i < 1000; i++) {
            String cpf = DemoIdentity.cpf();
            String password = DemoIdentity.password();
            assertThat(Documents.isValidCpf(cpf)).isTrue();
            assertThat(Documents.isValidCnpj(DemoIdentity.cnpj())).isTrue();
            assertThat(TransactionPinService.isTrivial(DemoIdentity.pin())).isFalse();
            assertThatNoException().isThrownBy(() -> PasswordPolicy.check(password, "visitor-0a1b2c3d@demo.invalid",
                    cpf));
        }
    }
}
