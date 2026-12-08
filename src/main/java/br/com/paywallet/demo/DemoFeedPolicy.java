package br.com.paywallet.demo;

import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;

import br.com.paywallet.feed.PublicFeedPolicy;
import br.com.paywallet.user.UserRepository;

/** Visitors are anonymous, so their messages never reach the public feed; the seeded contacts' do. */
@Component
@ConditionalOnProperty(name = "app.demo.enabled", havingValue = "true")
class DemoFeedPolicy implements PublicFeedPolicy {

    private final UserRepository users;

    DemoFeedPolicy(UserRepository users) {
        this.users = users;
    }

    @Override
    public boolean mayPublish(Long payerId) {
        return users.findById(payerId).map(user -> !DemoAccountService.isVisitor(user.getEmail())).orElse(true);
    }
}
