package br.com.paywallet.external;

import org.springframework.mail.MailException;

class DailyMailLimitException extends MailException {

    DailyMailLimitException() {
        super("Daily email limit reached");
    }
}
