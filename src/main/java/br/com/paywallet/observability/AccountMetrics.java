package br.com.paywallet.observability;

import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;

/** Refunds and chargebacks still reach closed accounts, whose owners can no longer move the money out. */
@Component
class AccountMetrics {

    private final JdbcTemplate jdbc;

    AccountMetrics(JdbcTemplate jdbc, MeterRegistry registry) {
        this.jdbc = jdbc;
        Gauge.builder("paywallet.accounts.closed.with.balance", this::closedWithBalance)
                .description("Closed accounts whose wallet still holds money")
                .register(registry);
    }

    private double closedWithBalance() {
        try {
            Long count = jdbc.queryForObject("""
                    SELECT count(*) FROM accounts a JOIN users u ON u.id = a.owner_id
                     WHERE a.type = 'USER_WALLET' AND a.balance <> 0 AND u.closed_at IS NOT NULL
                    """, Long.class);
            return count == null ? 0 : count;
        } catch (DataAccessException e) {
            return Double.NaN;
        }
    }
}
