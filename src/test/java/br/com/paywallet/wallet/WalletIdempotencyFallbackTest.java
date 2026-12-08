package br.com.paywallet.wallet;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.when;

import java.math.BigDecimal;
import java.util.Optional;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.TimeUnit;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

import br.com.paywallet.IntegrationTest;
import br.com.paywallet.hotdata.IdempotencyGuard;
import br.com.paywallet.ledger.LedgerService;
import br.com.paywallet.user.UserType;
import br.com.paywallet.wallet.WalletDtos.TransferRequest;

/** Every request holds the Redis lock at once, as after a lock expiry or a failover: the UNIQUE key decides. */
class WalletIdempotencyFallbackTest extends IntegrationTest {

    @MockitoBean IdempotencyGuard idempotencyGuard;
    @Autowired LedgerService ledger;

    @Test
    void uniqueKeyMovesMoneyOnceWhenTheLockLetsEveryRequestThrough() throws Exception {
        // Five stays within the fraud velocity rule.
        int requests = 5;
        var allHoldTheLock = new CyclicBarrier(requests);
        when(idempotencyGuard.tryAcquire(anyString())).thenAnswer(call -> {
            allHoldTheLock.await(10, TimeUnit.SECONDS);
            return Optional.of("token");
        });
        var payer = newUserWithBalance("Fallback Payer", "100.00");
        var payee = newUser(UserType.COMMON, "Fallback Payee");
        var key = newKey();
        var request = new TransferRequest(BigDecimal.TEN, payee.id(), null, null);

        var outcomes = WalletIntegrationTest.runConcurrently(requests,
                () -> walletService.transfer(payer.id(), request, key).replayed() ? "replay" : "created");

        assertThat(outcomes).containsOnlyOnce("created").containsOnly("created", "replay");
        assertThat(balanceOf(payer)).isEqualByComparingTo("90.00");
        assertThat(balanceOf(payee)).isEqualByComparingTo("10.00");
        assertThat(ledger.reconcile().consistent()).isTrue();
    }
}
