package br.com.paywallet.external;

import java.time.Clock;
import java.time.Duration;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataAccessException;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Component;

import br.com.paywallet.exception.TooManyRequestsException;

/**
 * A cap on emails per UTC day across every instance, for a mail account with a daily sending limit of its own. Off
 * when the limit is zero. When Redis cannot be reached nothing is sent, since the cap is the point.
 */
@Component
public class MailQuota {

    private static final Logger log = LoggerFactory.getLogger(MailQuota.class);
    private static final long DAY = 86400;

    private final StringRedisTemplate redis;
    private final int dailyLimit;
    private final Clock clock;

    MailQuota(StringRedisTemplate redis, @Value("${app.mail.daily-limit}") int dailyLimit, Clock clock) {
        this.redis = redis;
        this.dailyLimit = dailyLimit;
        this.clock = clock;
    }

    /** Turns a request away when its email could not go out today, instead of leaving someone waiting for a code. */
    public void checkAvailable() {
        if (dailyLimit > 0 && sentToday() >= dailyLimit) {
            throw new TooManyRequestsException("Today's email limit has been reached, so no code can be sent. "
                    + "Please try again tomorrow.");
        }
    }

    boolean tryAcquire() {
        if (dailyLimit <= 0) {
            return true;
        }
        String key = key();
        try {
            Long sent = redis.opsForValue().increment(key);
            if (sent != null && sent == 1) {
                redis.expire(key, Duration.ofSeconds(DAY));
            }
            return sent != null && sent <= dailyLimit;
        } catch (DataAccessException e) {
            log.warn("Email not sent, the daily limit could not be checked: {}", e.getMessage());
            return false;
        }
    }

    private long sentToday() {
        try {
            String sent = redis.opsForValue().get(key());
            return sent == null ? 0 : Long.parseLong(sent);
        } catch (DataAccessException e) {
            return dailyLimit;
        }
    }

    private String key() {
        return "mail:daily:" + now() / DAY;
    }

    private long now() {
        return clock.instant().getEpochSecond();
    }
}
