package br.com.paywallet.external;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;

import org.junit.jupiter.api.Test;
import org.springframework.data.redis.RedisConnectionFailureException;
import org.springframework.data.redis.core.StringRedisTemplate;

import br.com.paywallet.exception.TooManyRequestsException;

class MailQuotaTest {

    private final StringRedisTemplate redis = mock(StringRedisTemplate.class);
    private final Clock clock = Clock.fixed(Instant.parse("2001-01-01T10:00:00Z"), ZoneOffset.UTC);

    @Test
    void zeroLimitSendsEverythingWithoutTouchingRedis() {
        var quota = new MailQuota(redis, 0, clock);

        assertThat(quota.tryAcquire()).isTrue();
        assertThatCode(quota::checkAvailable).doesNotThrowAnyException();
        verifyNoInteractions(redis);
    }

    @Test
    void sendsNothingWhenTheCountCannotBeKept() {
        when(redis.opsForValue()).thenThrow(new RedisConnectionFailureException("down"));
        var quota = new MailQuota(redis, 100, clock);

        assertThat(quota.tryAcquire()).isFalse();
        assertThatThrownBy(quota::checkAvailable).isInstanceOf(TooManyRequestsException.class);
    }
}
