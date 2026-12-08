package br.com.paywallet.user;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

class DocumentsTest {

    @ParameterizedTest
    @ValueSource(strings = {"52998224725", "12345678909"})
    void acceptsCpfsWithCorrectCheckDigits(String cpf) {
        assertThat(Documents.isValidCpf(cpf)).isTrue();
    }

    @ParameterizedTest
    @ValueSource(strings = {"52998224724", "52998224715", "11111111111", "00000000000", "5299822472", "5299822472a"})
    void rejectsMalformedCpfs(String cpf) {
        assertThat(Documents.isValidCpf(cpf)).isFalse();
    }

    @ParameterizedTest
    @ValueSource(strings = {"11222333000181", "11444777000161"})
    void acceptsCnpjsWithCorrectCheckDigits(String cnpj) {
        assertThat(Documents.isValidCnpj(cnpj)).isTrue();
    }

    @ParameterizedTest
    @ValueSource(strings = {"11222333000180", "11222333000191", "22222222222222", "52998224725", "1122233300018a"})
    void rejectsMalformedCnpjs(String cnpj) {
        assertThat(Documents.isValidCnpj(cnpj)).isFalse();
    }
}
