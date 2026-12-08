package br.com.paywallet.auth;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.awaitility.Awaitility.await;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.math.BigDecimal;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.transaction.support.TransactionTemplate;

import br.com.paywallet.IntegrationTest;
import br.com.paywallet.exception.BusinessException;
import br.com.paywallet.ledger.AccountType;
import br.com.paywallet.ledger.LedgerService;
import br.com.paywallet.ledger.LedgerService.Leg;
import br.com.paywallet.ledger.LedgerService.PostCommand;
import br.com.paywallet.ledger.LedgerTransactionType;
import br.com.paywallet.user.UserDtos.UserResponse;
import br.com.paywallet.user.UserType;
import br.com.paywallet.wallet.WalletDtos.TransferRequest;

class AccountClosureIntegrationTest extends IntegrationTest {

    @Autowired AccountClosureService closures;
    @Autowired LedgerService ledger;
    @Autowired TransactionTemplate transactions;

    @Test
    void anAccountWithNothingToSettleCanBeClosed() throws Exception {
        var user = newUser(UserType.COMMON, "Leaving Customer");
        var token = as(user);
        mvc.perform(post("/pix/keys").with(token).contentType(MediaType.APPLICATION_JSON).content("{\"type\":\"EVP\"}"))
                .andExpect(status().isCreated());
        mvc.perform(post("/cards").with(token).contentType(MediaType.APPLICATION_JSON).content("{\"type\":\"DEBIT\"}"))
                .andExpect(status().isCreated());

        mvc.perform(get("/auth/account/closure").with(token))
                .andExpect(jsonPath("$.closable").value(true))
                .andExpect(jsonPath("$.blockers").isEmpty());
        close(user, "wrong-password-123").andExpect(status().isUnprocessableEntity());
        close(user, PASSWORD).andExpect(status().isNoContent());

        mvc.perform(get("/users/{id}/balance", user.id()).with(token))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.detail").value("This account is closed"));
        mvc.perform(post("/auth/login").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"%s\",\"password\":\"%s\"}".formatted(user.email(), PASSWORD)))
                .andExpect(status().isForbidden());
        assertThat(jdbc.queryForObject("SELECT count(*) FROM pix_keys WHERE user_id = ?", Long.class, user.id()))
                .isZero();
        assertThat(jdbc.queryForList("SELECT status FROM cards WHERE user_id = ?", String.class, user.id()))
                .containsOnly("CANCELLED");
        assertThat(jdbc.queryForObject("SELECT count(*) FROM refresh_tokens WHERE user_id = ? AND revoked_at IS NULL",
                Long.class, user.id())).isZero();

        var sender = newUserWithBalance("Late Sender", "10.00");
        mvc.perform(post("/transfer").with(as(sender)).header("Idempotency-Key", newKey())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"value\": 5, \"payee\": %d}".formatted(user.id())))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.detail").value("The recipient's account is closed"));

        var admin = newUser(UserType.COMMON, "Closure Admin");
        makeAdmin(admin);
        mvc.perform(post("/users/{id}/deposit", user.id()).with(as(admin)).header("Idempotency-Key", newKey())
                        .contentType(MediaType.APPLICATION_JSON).content("{\"value\": 5}"))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.detail").value("The account is closed"));
    }

    @Test
    void moneyLeftInTheAccountBlocksTheClosure() throws Exception {
        var user = newUserWithBalance("Customer With Balance", "3.00");

        mvc.perform(get("/auth/account/closure").with(as(user)))
                .andExpect(jsonPath("$.closable").value(false))
                .andExpect(jsonPath("$.blockers[0]").value("Transfer out your balance"));
        close(user, PASSWORD).andExpect(status().isUnprocessableEntity());
        assertThat(jdbc.queryForObject("SELECT closed_at IS NULL FROM users WHERE id = ?", Boolean.class, user.id()))
                .isTrue();
    }

    @Test
    void aTransferThatReachesTheLedgerAfterTheClosureIsRefused() throws Exception {
        var sender = newUserWithBalance("Racing Sender", "10.00");
        var user = newUser(UserType.COMMON, "Closing Payee");
        when(authorizationClient.isAuthorized()).thenAnswer(invocation -> {
            close(user, PASSWORD).andExpect(status().isNoContent());
            return true;
        });

        assertThatThrownBy(() -> walletService.transfer(sender.id(),
                new TransferRequest(new BigDecimal("5.00"), user.id(), null, null), newKey()))
                .isInstanceOf(BusinessException.class)
                .hasMessage("The recipient's account is closed");
        assertThat(balanceOf(sender)).isEqualByComparingTo("10.00");
        assertThat(walletBalance(user)).isZero();
    }

    @Test
    void aClosureWaitsForACreditInProgressAndSeesTheBalance() throws Exception {
        var user = newUser(UserType.COMMON, "Customer Being Paid");
        var credited = new CountDownLatch(1);
        var commit = new CountDownLatch(1);
        var credit = CompletableFuture.runAsync(() -> transactions.executeWithoutResult(status -> {
            ledger.post(new PostCommand(LedgerTransactionType.CASH_IN, "cashin:race:" + newKey(), "Deposit",
                    List.of(Leg.debit(AccountType.CASH_IN_ACCOUNT_ID, 300),
                            Leg.credit(ledger.walletOf(user.id()).getId(), 300))));
            credited.countDown();
            try {
                commit.await(10, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }));
        assertThat(credited.await(10, TimeUnit.SECONDS)).isTrue();

        var closure = CompletableFuture.supplyAsync(() -> {
            try {
                closures.close(user.id(), PASSWORD, null);
                return "closed";
            } catch (BusinessException e) {
                return e.getMessage();
            }
        });
        await().atMost(Duration.ofSeconds(10)).until(() -> jdbc.queryForObject(
                "SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND datname = current_database()",
                Long.class) > 0);
        commit.countDown();
        credit.get(10, TimeUnit.SECONDS);

        assertThat(closure.get(10, TimeUnit.SECONDS)).contains("Transfer out your balance");
        assertThat(jdbc.queryForObject("SELECT closed_at IS NULL FROM users WHERE id = ?", Boolean.class, user.id()))
                .isTrue();
    }

    private ResultActions close(UserResponse user, String password) throws Exception {
        return mvc.perform(post("/auth/account/closure").with(as(user)).contentType(MediaType.APPLICATION_JSON)
                .content("{\"password\":\"%s\"}".formatted(password)));
    }

    private long walletBalance(UserResponse user) {
        return jdbc.queryForObject("SELECT balance FROM accounts WHERE owner_id = ? AND type = 'USER_WALLET'",
                Long.class, user.id());
    }
}
