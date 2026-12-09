package br.com.paywallet.external;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.mail.SimpleMailMessage;
import org.springframework.mail.javamail.JavaMailSender;
import org.springframework.stereotype.Component;

@Component
class SmtpEmailSender implements EmailSender {

    private final JavaMailSender mail;
    private final MailQuota quota;
    private final String from;

    SmtpEmailSender(JavaMailSender mail, MailQuota quota, @Value("${app.mail.from}") String from) {
        this.mail = mail;
        this.quota = quota;
        this.from = from;
    }

    @Override
    public void send(String to, String subject, String text) {
        if (!quota.tryAcquire()) {
            throw new DailyMailLimitException();
        }
        var message = new SimpleMailMessage();
        message.setFrom(from);
        message.setTo(to);
        message.setSubject(subject);
        message.setText(text);
        mail.send(message);
    }
}
