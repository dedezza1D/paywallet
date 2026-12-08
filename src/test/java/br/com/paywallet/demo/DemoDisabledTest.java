package br.com.paywallet.demo;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;

class DemoDisabledTest {

    private final ApplicationContextRunner runner = new ApplicationContextRunner().withUserConfiguration(
            DemoController.class, DemoAccountService.class, DemoQuota.class, DemoSeeder.class, DemoFeedPolicy.class);

    @Test
    void nothingOfTheDemoIsLoadedByDefault() {
        runner.run(context -> assertThat(context).hasNotFailed().doesNotHaveBean(DemoController.class)
                .doesNotHaveBean(DemoAccountService.class).doesNotHaveBean(DemoQuota.class)
                .doesNotHaveBean(DemoSeeder.class).doesNotHaveBean(DemoFeedPolicy.class));
    }

    @Test
    void nothingOfTheDemoIsLoadedWhenDisabled() {
        runner.withPropertyValues("app.demo.enabled=false").run(context -> assertThat(context).hasNotFailed()
                .doesNotHaveBean(DemoController.class).doesNotHaveBean(DemoSeeder.class));
    }
}
