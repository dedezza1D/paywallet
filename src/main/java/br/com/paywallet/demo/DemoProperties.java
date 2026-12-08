package br.com.paywallet.demo;

import java.math.BigDecimal;

import org.springframework.boot.context.properties.ConfigurationProperties;

@ConfigurationProperties("app.demo")
public record DemoProperties(boolean enabled, BigDecimal initialBalance, int maxPerIpPerHour, int maxPerDay,
        boolean seedOnStartup) {
}
