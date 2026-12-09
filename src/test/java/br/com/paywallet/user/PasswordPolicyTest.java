package br.com.paywallet.user;

import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.Test;

import br.com.paywallet.exception.BusinessException;

class PasswordPolicyTest {

    @Test
    void rejectsPasswordContainingTheAlphanumericCnpjInAnyCase() {
        assertThatThrownBy(() -> PasswordPolicy.check("minha senha 12abc34501de35", "loja@mail.com", "12ABC34501DE35"))
                .isInstanceOf(BusinessException.class)
                .hasMessage("Password must not contain your email or document");
    }
}
