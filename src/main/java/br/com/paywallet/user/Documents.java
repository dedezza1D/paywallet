package br.com.paywallet.user;

public final class Documents {

    private static final int[] CPF_WEIGHTS = {11, 10, 9, 8, 7, 6, 5, 4, 3, 2};
    private static final int[] CNPJ_WEIGHTS = {6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2};

    private Documents() {
    }

    public static boolean isValidCpf(String document) {
        return hasValidCheckDigits(document, 11, CPF_WEIGHTS);
    }

    public static boolean isValidCnpj(String document) {
        return hasValidCheckDigits(document, 14, CNPJ_WEIGHTS);
    }

    // Mod 11 for both check digits; the first one leaves out the leading weight. Repeated digits pass mod 11 but are
    // not issued.
    private static boolean hasValidCheckDigits(String document, int length, int[] weights) {
        if (document == null || document.length() != length || !document.chars().allMatch(c -> c >= '0' && c <= '9')
                || document.chars().distinct().count() == 1) {
            return false;
        }
        for (int digits = length - 2; digits < length; digits++) {
            int offset = weights.length - digits;
            int sum = 0;
            for (int i = 0; i < digits; i++) {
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
