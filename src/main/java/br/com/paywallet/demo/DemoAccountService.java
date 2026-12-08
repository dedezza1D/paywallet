package br.com.paywallet.demo;

import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import br.com.paywallet.auth.TransactionPinService;
import br.com.paywallet.demo.DemoDtos.Credentials;
import br.com.paywallet.user.UserDtos.CreateUserRequest;
import br.com.paywallet.user.UserService;
import br.com.paywallet.user.UserType;
import br.com.paywallet.wallet.WalletService;

/** Throwaway accounts for visitors of the public demo, opened without sign-up and funded with fake money. */
@Service
@ConditionalOnProperty(name = "app.demo.enabled", havingValue = "true")
class DemoAccountService {

    // Reserved for invalid names (RFC 2606): nothing sent to these addresses can reach a real mailbox.
    private static final String VISITOR_DOMAIN = "@demo.invalid";

    private final UserService users;
    private final TransactionPinService pins;
    private final WalletService wallet;
    private final DemoQuota quota;
    private final DemoProperties props;

    DemoAccountService(UserService users, TransactionPinService pins, WalletService wallet, DemoQuota quota,
                       DemoProperties props) {
        this.users = users;
        this.pins = pins;
        this.wallet = wallet;
        this.quota = quota;
        this.props = props;
    }

    @Transactional
    Credentials open(String clientIp) {
        quota.acquire(clientIp);
        var credentials = new Credentials("visitor-" + DemoIdentity.hex(4) + VISITOR_DOMAIN, DemoIdentity.password(),
                DemoIdentity.pin());
        var user = users.createVerified(new CreateUserRequest("Demo Visitor", DemoIdentity.cpf(),
                credentials.email(), credentials.password(), UserType.COMMON, true));
        pins.change(user.getId(), credentials.password(), credentials.pin());
        wallet.deposit(user.getId(), props.initialBalance(), "demo-initial-balance");
        return credentials;
    }

    static boolean isVisitor(String email) {
        return email.endsWith(VISITOR_DOMAIN);
    }
}
