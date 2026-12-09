package br.com.paywallet.external;

import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import org.junit.jupiter.api.Test;
import org.springframework.mail.MailException;
import org.springframework.mail.SimpleMailMessage;
import org.springframework.mail.javamail.JavaMailSender;

class SmtpEmailSenderTest {

    private final JavaMailSender mail = mock(JavaMailSender.class);
    private final MailQuota quota = mock(MailQuota.class);
    private final SmtpEmailSender sender = new SmtpEmailSender(mail, quota, "PayWallet <no-reply@example.com>");

    @Test
    void sendsWhileTheDailyLimitAllows() {
        when(quota.tryAcquire()).thenReturn(true);

        sender.send("maria@example.com", "Subject", "Text");

        verify(mail).send(any(SimpleMailMessage.class));
    }

    @Test
    void refusesOnceTheDailyLimitIsReached() {
        when(quota.tryAcquire()).thenReturn(false);

        assertThatThrownBy(() -> sender.send("maria@example.com", "Subject", "Text"))
                .isInstanceOf(MailException.class);
        verify(mail, never()).send(any(SimpleMailMessage.class));
    }
}
