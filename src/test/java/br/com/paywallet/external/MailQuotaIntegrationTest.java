package br.com.paywallet.external;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.redis.core.StringRedisTemplate;

import br.com.paywallet.IntegrationTest;
import br.com.paywallet.exception.TooManyRequestsException;

class MailQuotaIntegrationTest extends IntegrationTest {

    @Autowired StringRedisTemplate redis;

    @AfterEach
    void clearCounts() {
        redis.delete(List.of("mail:daily:11323", "mail:daily:11324"));
    }

    @Test
    void countsEverySendAcrossInstancesAndStartsOverTheNextDay() {
        var monday = Clock.fixed(Instant.parse("2001-01-01T10:00:00Z"), ZoneOffset.UTC);
        var first = new MailQuota(redis, 2, monday);
        var second = new MailQuota(redis, 2, monday);

        assertThat(first.tryAcquire()).isTrue();
        assertThat(second.tryAcquire()).isTrue();
        assertThat(first.tryAcquire()).isFalse();
        assertThatThrownBy(second::checkAvailable).isInstanceOf(TooManyRequestsException.class);

        var tuesday = new MailQuota(redis, 2, Clock.fixed(Instant.parse("2001-01-02T00:00:00Z"), ZoneOffset.UTC));
        assertThatCode(tuesday::checkAvailable).doesNotThrowAnyException();
        assertThat(tuesday.tryAcquire()).isTrue();
    }
}
