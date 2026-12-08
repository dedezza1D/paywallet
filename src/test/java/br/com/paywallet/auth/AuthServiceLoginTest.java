package br.com.paywallet.auth;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.RETURNS_MOCKS;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.spy;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.util.Optional;

import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.crypto.password.PasswordEncoder;

import br.com.paywallet.exception.InvalidCredentialsException;
import br.com.paywallet.user.User;
import br.com.paywallet.user.UserRepository;

class AuthServiceLoginTest {

    private final UserRepository users = mock(UserRepository.class);
    private final PasswordEncoder encoder = spy(new BCryptPasswordEncoder(4));
    private final AuthService auth = new AuthService(users, encoder, null, null,
            mock(LoginAttemptLimiter.class, RETURNS_MOCKS), null, null, null);

    @Test
    void unknownEmailsRunTheSameBcryptCheckAsWrongPasswords() {
        var user = mock(User.class);
        String storedHash = encoder.encode("the-right-password");
        when(user.getPassword()).thenReturn(storedHash);
        when(users.findByEmail("known@mail.com")).thenReturn(Optional.of(user));
        when(users.findByEmail("unknown@mail.com")).thenReturn(Optional.empty());

        assertThatThrownBy(() -> auth.login("known@mail.com", "a-wrong-password", null))
                .isInstanceOf(InvalidCredentialsException.class);
        assertThatThrownBy(() -> auth.login("unknown@mail.com", "a-wrong-password", null))
                .isInstanceOf(InvalidCredentialsException.class);

        var hashes = ArgumentCaptor.forClass(String.class);
        verify(encoder, times(2)).matches(eq("a-wrong-password"), hashes.capture());
        assertThat(hashes.getAllValues()).hasSize(2).allSatisfy(hash -> assertThat(hash).startsWith("$2a$04$"));
    }
}
