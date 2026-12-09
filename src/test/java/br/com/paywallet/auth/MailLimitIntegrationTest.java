package br.com.paywallet.auth;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.time.Clock;
import java.util.UUID;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.http.MediaType;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.ResultActions;

import br.com.paywallet.IntegrationTest;

@TestPropertySource(properties = "app.mail.daily-limit=2")
class MailLimitIntegrationTest extends IntegrationTest {

    @Autowired StringRedisTemplate redis;
    @Autowired Clock clock;

    @AfterEach
    void clearCount() {
        redis.delete(todayKey());
    }

    @Test
    void signUpAndCodeRequestsPauseOnceTodaysEmailsAreSpent() throws Exception {
        redis.opsForValue().set(todayKey(), "2");
        String email = "limit-%s@mail.com".formatted(UUID.randomUUID());

        signUp(email).andExpect(status().isTooManyRequests())
                .andExpect(header().doesNotExist("Retry-After"))
                .andExpect(jsonPath("$.detail").value(
                        "Today's email limit has been reached, so no code can be sent. Please try again tomorrow."));
        send("/auth/email/verification-code", "{\"email\":\"%s\"}".formatted(email))
                .andExpect(status().isTooManyRequests());
        send("/auth/password/forgot", "{\"email\":\"%s\"}".formatted(email))
                .andExpect(status().isTooManyRequests());
        assertThat(jdbc.queryForObject("SELECT count(*) FROM users WHERE email = ?", Integer.class, email)).isZero();

        redis.delete(todayKey());
        signUp(email).andExpect(status().isAccepted());
    }

    private String todayKey() {
        return "mail:daily:" + clock.instant().getEpochSecond() / 86400;
    }

    private ResultActions signUp(String email) throws Exception {
        return send("/users", """
                {"fullName": "New Customer", "document": "%s", "email": "%s", "password": "%s", "type": "COMMON",
                 "acceptedTerms": true}
                """.formatted(randomCpf(), email, PASSWORD));
    }

    private ResultActions send(String path, String json) throws Exception {
        return mvc.perform(post(path).contentType(MediaType.APPLICATION_JSON).content(json));
    }
}
