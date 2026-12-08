package br.com.paywallet.demo;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.awaitility.Awaitility.await;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.ResultActions;

import com.jayway.jsonpath.JsonPath;

import br.com.paywallet.IntegrationTest;
import br.com.paywallet.exception.TooManyRequestsException;
import br.com.paywallet.feed.FeedService;
import br.com.paywallet.feed.Visibility;

class DemoIntegrationTest extends IntegrationTest {

    @Autowired DemoSeeder seeder;
    @Autowired FeedService feed;
    @Autowired StringRedisTemplate redis;

    @BeforeEach
    void seed() {
        seeder.seed();
    }

    @Test
    void visitorGetsASignedInAccountWithFakeMoneyAndAPin() throws Exception {
        var visitor = openDemo();

        mvc.perform(get("/users/{id}/balance", visitor.id()).header("Authorization", "Bearer " + visitor.token()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.balance").value(1000.00));
        transfer(visitor, contact("bia@contacts.demo.invalid"), "Thanks!").andExpect(status().isCreated());
        mvc.perform(post("/auth/login").contentType(MediaType.APPLICATION_JSON).content("""
                        {"email": "%s", "password": "%s"}""".formatted(visitor.email(), visitor.password())))
                .andExpect(status().isOk());
        verify(emailSender, never()).send(eq(visitor.email()), anyString(), anyString());
    }

    @Test
    void visitorMessagesStayOffThePublicFeed() throws Exception {
        var visitor = openDemo();
        long bia = contact("bia@contacts.demo.invalid");
        String message = "visitor " + newKey();

        transfer(visitor, bia, message).andExpect(status().isCreated());

        await().atMost(Duration.ofSeconds(20)).untilAsserted(() -> {
            assertThat(feed.userFeed(bia, PageRequest.of(0, 50)).getContent())
                    .anySatisfy(item -> {
                        assertThat(item.message()).isEqualTo(message);
                        assertThat(item.visibility()).isEqualTo(Visibility.PRIVATE);
                    });
            mvc.perform(get("/feed").param("size", "100"))
                    .andExpect(jsonPath("$.content[?(@.message == '%s')]".formatted(message)).isEmpty())
                    .andExpect(jsonPath("$.content[?(@.message == 'Pizza night 🍕')]").exists());
        });
    }

    @Test
    void seedingAgainKeepsOneSetOfContacts() throws Exception {
        seeder.seed();

        assertThat(jdbc.queryForObject("SELECT count(*) FROM users WHERE email LIKE '%@contacts.demo.invalid'",
                Long.class)).isEqualTo(3);
        mvc.perform(get("/auth/demo"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.initialBalance").value(1000.00))
                .andExpect(jsonPath("$.contacts.length()").value(3))
                .andExpect(jsonPath("$.contacts[0].pixKey").value("bia@contacts.demo.invalid"));
    }

    @Test
    void quotaCapsAccountsPerAddressAndPerDay() {
        var quota = new DemoQuota(redis, 2, 3, Clock.fixed(Instant.parse("2001-01-01T10:00:00Z"), ZoneOffset.UTC));

        quota.acquire("203.0.113.1");
        quota.acquire("203.0.113.1");
        assertThatThrownBy(() -> quota.acquire("203.0.113.1")).isInstanceOf(TooManyRequestsException.class)
                .hasMessageContaining("this address");
        quota.acquire("203.0.113.2");
        assertThatThrownBy(() -> quota.acquire("203.0.113.3")).isInstanceOf(TooManyRequestsException.class)
                .hasMessageContaining("today");
    }

    private record Visitor(long id, String email, String password, String pin, String token) {
    }

    private Visitor openDemo() throws Exception {
        String body = mvc.perform(post("/auth/demo"))
                .andExpect(status().isOk())
                .andExpect(header().string("Cache-Control", "no-store"))
                .andReturn().getResponse().getContentAsString();
        String email = JsonPath.read(body, "$.credentials.email");
        assertThat(DemoAccountService.isVisitor(email)).isTrue();
        long id = jdbc.queryForObject("SELECT id FROM users WHERE email = ?", Long.class, email);
        return new Visitor(id, email, JsonPath.read(body, "$.credentials.password"),
                JsonPath.read(body, "$.credentials.pin"), JsonPath.read(body, "$.tokens.accessToken"));
    }

    private long contact(String email) {
        return jdbc.queryForObject("SELECT id FROM users WHERE email = ?", Long.class, email);
    }

    private ResultActions transfer(Visitor visitor, long payee, String message) throws Exception {
        return mvc.perform(post("/transfer").header("Authorization", "Bearer " + visitor.token())
                .header("X-Transaction-Pin", visitor.pin()).header("Idempotency-Key", newKey())
                .contentType(MediaType.APPLICATION_JSON).content("""
                        {"value": 10.00, "payee": %d, "message": "%s", "visibility": "PUBLIC"}
                        """.formatted(payee, message)));
    }
}
