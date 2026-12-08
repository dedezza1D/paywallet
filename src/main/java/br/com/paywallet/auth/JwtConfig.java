package br.com.paywallet.auth;

import java.security.KeyFactory;
import java.security.KeyPairGenerator;
import java.security.NoSuchAlgorithmException;
import java.security.interfaces.RSAPrivateCrtKey;
import java.security.interfaces.RSAPublicKey;
import java.security.spec.InvalidKeySpecException;
import java.security.spec.PKCS8EncodedKeySpec;
import java.security.spec.RSAPublicKeySpec;
import java.security.spec.X509EncodedKeySpec;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.regex.Pattern;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.security.oauth2.core.DelegatingOAuth2TokenValidator;
import org.springframework.security.oauth2.jose.jws.SignatureAlgorithm;
import org.springframework.security.oauth2.jwt.JwtClaimNames;
import org.springframework.security.oauth2.jwt.JwtClaimValidator;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.security.oauth2.jwt.JwtEncoder;
import org.springframework.security.oauth2.jwt.JwtValidators;
import org.springframework.security.oauth2.jwt.NimbusJwtDecoder;
import org.springframework.security.oauth2.jwt.NimbusJwtEncoder;
import org.springframework.util.StringUtils;

import com.nimbusds.jose.JOSEException;
import com.nimbusds.jose.jwk.JWK;
import com.nimbusds.jose.jwk.JWKSet;
import com.nimbusds.jose.jwk.RSAKey;
import com.nimbusds.jose.jwk.source.ImmutableJWKSet;

/**
 * RS256 (asymmetric) tokens: only this application signs, but any service can validate them with the
 * public key published at /.well-known/jwks.json.
 */
@Configuration
public class JwtConfig {

    private static final Logger log = LoggerFactory.getLogger(JwtConfig.class);
    private static final Pattern PUBLIC_KEY_PEM =
            Pattern.compile("-----BEGIN PUBLIC KEY-----([^-]+)-----END PUBLIC KEY-----");

    @Bean
    RSAKey jwtSigningKey(SecurityProperties props) {
        String pem = props.jwt().privateKey();
        return withThumbprintId(StringUtils.hasText(pem) ? fromPem(pem) : generate());
    }

    /**
     * The signing key plus the accepted public keys, selected by the token's kid. Accepting the next key before
     * signing with it, and the previous one until its tokens expire, lets instances rotate one at a time.
     */
    @Bean
    JWKSet jwtVerificationKeys(RSAKey jwtSigningKey, SecurityProperties props) {
        var keys = new ArrayList<JWK>();
        keys.add(jwtSigningKey.toPublicJWK());
        keys.addAll(acceptedPublicKeys(props.jwt().acceptedPublicKeys()));
        return new JWKSet(keys);
    }

    @Bean
    JwtEncoder jwtEncoder(RSAKey jwtSigningKey) {
        return new NimbusJwtEncoder(new ImmutableJWKSet<>(new JWKSet(jwtSigningKey)));
    }

    /** Validates signature (RS256 only), expiry, issuer and audience. */
    @Bean
    JwtDecoder jwtDecoder(JWKSet jwtVerificationKeys, SecurityProperties props) {
        var decoder = NimbusJwtDecoder.withJwkSource(new ImmutableJWKSet<>(jwtVerificationKeys))
                .jwsAlgorithm(SignatureAlgorithm.RS256)
                .build();
        String audience = props.jwt().audience();
        decoder.setJwtValidator(new DelegatingOAuth2TokenValidator<>(
                JwtValidators.createDefaultWithIssuer(props.jwt().issuer()),
                new JwtClaimValidator<List<String>>(JwtClaimNames.AUD, aud -> aud != null && aud.contains(audience))));
        return decoder;
    }

    private static RSAKey withThumbprintId(RSAKey key) {
        try {
            return new RSAKey.Builder(key).keyID(key.computeThumbprint().toString()).build();
        } catch (JOSEException e) {
            throw new IllegalStateException("Could not compute the JWT key id", e);
        }
    }

    private static List<RSAKey> acceptedPublicKeys(String pems) {
        if (!StringUtils.hasText(pems)) {
            return List.of();
        }
        var keys = new ArrayList<RSAKey>();
        var matcher = PUBLIC_KEY_PEM.matcher(pems);
        try {
            var factory = KeyFactory.getInstance("RSA");
            while (matcher.find()) {
                byte[] der = Base64.getDecoder().decode(matcher.group(1).replaceAll("\\s", ""));
                var publicKey = (RSAPublicKey) factory.generatePublic(new X509EncodedKeySpec(der));
                keys.add(withThumbprintId(new RSAKey.Builder(publicKey).build()));
            }
        } catch (NoSuchAlgorithmException | InvalidKeySpecException | IllegalArgumentException | ClassCastException e) {
            throw new IllegalStateException("Invalid app.security.jwt.accepted-public-keys: expected RSA public key PEMs",
                    e);
        }
        if (keys.isEmpty()) {
            throw new IllegalStateException("Invalid app.security.jwt.accepted-public-keys: expected RSA public key PEMs");
        }
        return keys;
    }

    private static RSAKey fromPem(String pem) {
        try {
            String base64 = pem.replaceAll("-----(BEGIN|END) PRIVATE KEY-----", "").replaceAll("\\s", "");
            var factory = KeyFactory.getInstance("RSA");
            var privateKey = (RSAPrivateCrtKey) factory.generatePrivate(
                    new PKCS8EncodedKeySpec(Base64.getDecoder().decode(base64)));
            var publicKey = (RSAPublicKey) factory.generatePublic(
                    new RSAPublicKeySpec(privateKey.getModulus(), privateKey.getPublicExponent()));
            return new RSAKey.Builder(publicKey).privateKey(privateKey).build();
        } catch (NoSuchAlgorithmException | InvalidKeySpecException | IllegalArgumentException | ClassCastException e) {
            throw new IllegalStateException("Invalid app.security.jwt.private-key: expected an RSA PKCS#8 PEM", e);
        }
    }

    private static RSAKey generate() {
        log.warn("app.security.jwt.private-key is not set: using an ephemeral RSA key. "
                + "Tokens are invalidated on restart and do not work across instances.");
        try {
            var generator = KeyPairGenerator.getInstance("RSA");
            generator.initialize(2048);
            var pair = generator.generateKeyPair();
            return new RSAKey.Builder((RSAPublicKey) pair.getPublic()).privateKey(pair.getPrivate()).build();
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
