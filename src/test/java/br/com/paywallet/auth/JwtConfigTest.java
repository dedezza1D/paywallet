package br.com.paywallet.auth;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.security.Key;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.List;

import org.junit.jupiter.api.Test;
import org.springframework.security.oauth2.jose.jws.SignatureAlgorithm;
import org.springframework.security.oauth2.jwt.BadJwtException;
import org.springframework.security.oauth2.jwt.JwsHeader;
import org.springframework.security.oauth2.jwt.JwtClaimsSet;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.security.oauth2.jwt.JwtEncoderParameters;
import org.springframework.security.oauth2.jwt.NimbusJwtEncoder;

import com.nimbusds.jose.jwk.JWK;
import com.nimbusds.jose.jwk.JWKSet;
import com.nimbusds.jose.jwk.RSAKey;
import com.nimbusds.jose.jwk.gen.RSAKeyGenerator;
import com.nimbusds.jose.jwk.source.ImmutableJWKSet;

class JwtConfigTest {

    private static final String ISSUER = "https://api.test";
    private static final String AUDIENCE = "paywallet-api";

    private final JwtConfig config = new JwtConfig();

    @Test
    void acceptsTokensFromTheSigningKeyAndTheAcceptedKeysOnly() throws Exception {
        RSAKey current = new RSAKeyGenerator(2048).generate();
        RSAKey previous = new RSAKeyGenerator(2048).generate();
        RSAKey unknown = new RSAKeyGenerator(2048).generate();
        var props = props(pem("PRIVATE KEY", current.toPrivateKey()), pem("PUBLIC KEY", previous.toPublicKey()));

        RSAKey signingKey = config.jwtSigningKey(props);
        JWKSet verificationKeys = config.jwtVerificationKeys(signingKey, props);
        JwtDecoder decoder = config.jwtDecoder(verificationKeys, props);

        assertThat(decoder.decode(sign(signingKey)).getSubject()).isEqualTo("42");
        assertThat(decoder.decode(sign(withThumbprintId(previous))).getSubject()).isEqualTo("42");
        assertThatThrownBy(() -> decoder.decode(sign(withThumbprintId(unknown)))).isInstanceOf(BadJwtException.class);
        assertThat(verificationKeys.toPublicJWKSet().getKeys()).extracting(JWK::getKeyID)
                .containsExactly(signingKey.getKeyID(), withThumbprintId(previous).getKeyID());
        assertThat(verificationKeys.getKeys()).noneMatch(JWK::isPrivate);
    }

    @Test
    void rejectsAcceptedKeysThatAreNotRsaPublicKeyPems() throws Exception {
        RSAKey current = new RSAKeyGenerator(2048).generate();
        var props = props(pem("PRIVATE KEY", current.toPrivateKey()), "not a key");

        assertThatThrownBy(() -> config.jwtVerificationKeys(config.jwtSigningKey(props), props))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("accepted-public-keys");
    }

    private static SecurityProperties props(String privateKey, String acceptedPublicKeys) {
        return new SecurityProperties(
                new SecurityProperties.Jwt(ISSUER, AUDIENCE, Duration.ofMinutes(15), privateKey, acceptedPublicKeys),
                null, 0, null, false, null, null, null, 0, null);
    }

    private static RSAKey withThumbprintId(RSAKey key) throws Exception {
        return new RSAKey.Builder(key).keyID(key.computeThumbprint().toString()).build();
    }

    private static String sign(RSAKey key) {
        var claims = JwtClaimsSet.builder().issuer(ISSUER).audience(List.of(AUDIENCE)).subject("42")
                .issuedAt(Instant.now()).expiresAt(Instant.now().plusSeconds(60)).build();
        var header = JwsHeader.with(SignatureAlgorithm.RS256).keyId(key.getKeyID()).build();
        return new NimbusJwtEncoder(new ImmutableJWKSet<>(new JWKSet(key)))
                .encode(JwtEncoderParameters.from(header, claims)).getTokenValue();
    }

    private static String pem(String type, Key key) {
        return "-----BEGIN " + type + "-----\n" + Base64.getMimeEncoder().encodeToString(key.getEncoded())
                + "\n-----END " + type + "-----\n";
    }
}
