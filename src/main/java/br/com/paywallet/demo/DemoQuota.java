package br.com.paywallet.demo;

import java.time.Clock;
import java.time.Duration;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Component;

import br.com.paywallet.exception.TooManyRequestsException;

/** Caps demo accounts per address and hour, and in total per day. */
@Component
@ConditionalOnProperty(name = "app.demo.enabled", havingValue = "true")
class DemoQuota {

    private static final long HOUR = 3600;
    private static final long DAY = 86400;

    private final StringRedisTemplate redis;
    private final int maxPerIpPerHour;
    private final int maxPerDay;
    private final Clock clock;

    @Autowired
    DemoQuota(StringRedisTemplate redis, DemoProperties props, Clock clock) {
        this(redis, props.maxPerIpPerHour(), props.maxPerDay(), clock);
    }

    DemoQuota(StringRedisTemplate redis, int maxPerIpPerHour, int maxPerDay, Clock clock) {
        this.redis = redis;
        this.maxPerIpPerHour = maxPerIpPerHour;
        this.maxPerDay = maxPerDay;
        this.clock = clock;
    }

    void acquire(String ip) {
        long now = clock.instant().getEpochSecond();
        if (increment("demo:quota:ip:" + ip + ":" + now / HOUR, HOUR) > maxPerIpPerHour) {
            throw new TooManyRequestsException("Too many demo accounts from this address. Please try again later.",
                    Duration.ofSeconds(HOUR - now % HOUR));
        }
        if (increment("demo:quota:day:" + now / DAY, DAY) > maxPerDay) {
            throw new TooManyRequestsException("The demo has reached today's limit of accounts. Please try again "
                    + "tomorrow.", Duration.ofSeconds(DAY - now % DAY));
        }
    }

    private long increment(String key, long ttlSeconds) {
        Long count = redis.opsForValue().increment(key);
        if (count != null && count == 1) {
            redis.expire(key, Duration.ofSeconds(ttlSeconds));
        }
        return count == null ? 0 : count;
    }
}
