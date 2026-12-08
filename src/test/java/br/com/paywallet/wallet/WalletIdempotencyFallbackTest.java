package br.com.paywallet.wallet;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.math.BigDecimal;
import java.util.Optional;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.TimeUnit;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

import br.com.paywallet.IntegrationTest;
import br.com.paywallet.ledger.LedgerService;
import br.com.paywallet.user.UserType;
import br.com.paywallet.wallet.WalletDtos.TransferRequest;

class WalletIdempotencyFallbackTest extends IntegrationTest {

    @Autowired LedgerService ledger;

    @Test
    void uniqueKeyMovesMoneyOnceWhenTheLockLetsEveryRequestThrough() throws Exception {
        // Five stays within the fraud velocity rule.
        int requests = 5;
        doReturn(Optional.of("token")).when(idempotencyGuard).tryAcquire(anyString());
        // The authorizer is called after the second key lookup, so holding every request there sends all of them
        // to the insert and the UNIQUE key decides.
        var allPastTheLookup = new CyclicBarrier(requests);
        when(authorizationClient.isAuthorized()).thenAnswer(call -> {
            allPastTheLookup.await(10, TimeUnit.SECONDS);
            return true;
        });
        var payer = newUserWithBalance("Fallback Payer", "100.00");
        var payee = newUser(UserType.COMMON, "Fallback Payee");
        var key = newKey();
        var request = new TransferRequest(BigDecimal.TEN, payee.id(), null, null);

        var outcomes = WalletIntegrationTest.runConcurrently(requests,
                () -> walletService.transfer(payer.id(), request, key).replayed() ? "replay" : "created");

        assertThat(outcomes).containsOnlyOnce("created").containsOnly("created", "replay");
        verify(authorizationClient, times(requests)).isAuthorized();
        assertThat(balanceOf(payer)).isEqualByComparingTo("90.00");
        assertThat(balanceOf(payee)).isEqualByComparingTo("10.00");
        assertThat(walletService.limits(payer.id()).usedToday()).isEqualByComparingTo("10.00");
        assertThat(ledger.reconcile().consistent()).isTrue();
    }
}
