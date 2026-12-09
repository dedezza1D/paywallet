package br.com.paywallet.user;

import java.util.regex.Pattern;

public final class Documents {

    private static final Pattern CPF_FORMAT = Pattern.compile("[0-9]{11}");
    private static final Pattern CNPJ_FORMAT = Pattern.compile("[0-9A-Z]{12}[0-9]{2}");
    private static final int[] CPF_WEIGHTS = {11, 10, 9, 8, 7, 6, 5, 4, 3, 2};
    private static final int[] CNPJ_WEIGHTS = {6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2};

    private Documents() {
    }

    public static boolean isValidCpf(String document) {
        return hasValidCheckDigits(document, CPF_FORMAT, CPF_WEIGHTS);
    }

    public static boolean isValidCnpj(String document) {
        return hasValidCheckDigits(document, CNPJ_FORMAT, CNPJ_WEIGHTS);
    }

    // Mod 11 for both check digits; the first one leaves out the leading weight. Repeated digits pass mod 11 but are
    // not issued.
    private static boolean hasValidCheckDigits(String document, Pattern format, int[] weights) {
        if (document == null || !format.matcher(document).matches() || document.chars().distinct().count() == 1) {
            return false;
        }
        int length = document.length();
        for (int digits = length - 2; digits < length; digits++) {
            int offset = weights.length - digits;
            int sum = 0;
            for (int i = 0; i < digits; i++) {
                // ASCII code minus 48, as the Receita defines it: digits keep their value and A is worth 17.
                sum += (document.charAt(i) - '0') * weights[offset + i];
            }
            int remainder = sum % 11;
            if (document.charAt(digits) - '0' != (remainder < 2 ? 0 : 11 - remainder)) {
                return false;
            }
        }
        return true;
    }

    /**
     * CPFs are shown as ***.456.789-**, the masking used by Pix apps; CNPJs identify companies and are public.
     */
    public static String mask(String document) {
        if (document == null) {
            return null;
        }
        if (document.length() == 11) {
            return "***." + document.substring(3, 6) + "." + document.substring(6, 9) + "-**";
        }
        if (document.length() == 14) {
            return document.substring(0, 2) + "." + document.substring(2, 5) + "." + document.substring(5, 8)
                    + "/" + document.substring(8, 12) + "-" + document.substring(12);
        }
        return "***";
    }
}
