package br.com.paywallet.pix;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.Test;

import br.com.paywallet.exception.BusinessException;

class PixKeyTypeTest {

    @Test
    void alphanumericCnpjKeysAreDetectedAndUppercased() {
        assertThat(PixKeyType.detect("12.abc.345/01de-35")).isEqualTo(PixKeyType.CNPJ);
        assertThat(PixKeyType.CNPJ.normalize("12.abc.345/01de-35")).isEqualTo("12ABC34501DE35");
    }

    @Test
    void numericDocumentKeysAreUnchanged() {
        assertThat(PixKeyType.detect("11.222.333/0001-81")).isEqualTo(PixKeyType.CNPJ);
        assertThat(PixKeyType.CNPJ.normalize("11.222.333/0001-81")).isEqualTo("11222333000181");
        assertThat(PixKeyType.detect("529.982.247-25")).isEqualTo(PixKeyType.CPF);
    }

    @Test
    void rejectsCnpjKeysWithLettersInTheCheckDigits() {
        assertThatThrownBy(() -> PixKeyType.CNPJ.normalize("12ABC34501DEAB")).isInstanceOf(BusinessException.class);
    }
}
