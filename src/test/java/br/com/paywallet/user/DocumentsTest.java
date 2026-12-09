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
    @ValueSource(strings = {"52998224724", "52998224715", "11111111111", "00000000000", "5299822472", "5299822472a",
            "A2998224725"})
    void rejectsMalformedCpfs(String cpf) {
        assertThat(Documents.isValidCpf(cpf)).isFalse();
    }

    @ParameterizedTest
    @ValueSource(strings = {"11222333000181", "11444777000161", "12345678000195"})
    void acceptsNumericCnpjsWithCorrectCheckDigits(String cnpj) {
        assertThat(Documents.isValidCnpj(cnpj)).isTrue();
    }

    // Examples from the Receita Federal's alphanumeric CNPJ check digit manual and Q&A.
    @ParameterizedTest
    @ValueSource(strings = {"12ABC34501DE35", "AA345678000A29", "12345678000A08"})
    void acceptsAlphanumericCnpjsWithCorrectCheckDigits(String cnpj) {
        assertThat(Documents.isValidCnpj(cnpj)).isTrue();
    }

    @ParameterizedTest
    @ValueSource(strings = {"11222333000180", "11222333000191", "22222222222222", "52998224725", "1122233300018a",
            "12ABC34501DE45", "12ABC34501DE36", "12abc34501de35", "12ABC34501DEA5", "12ABC-4501DE35", "12ÁBC34501DE35",
            "12ABC34501DE3"})
    void rejectsMalformedCnpjs(String cnpj) {
        assertThat(Documents.isValidCnpj(cnpj)).isFalse();
    }
}
