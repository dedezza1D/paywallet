package br.com.paywallet.demo;

import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RestController;

import br.com.paywallet.auth.AuthService;
import br.com.paywallet.auth.Device;
import br.com.paywallet.demo.DemoDtos.DemoInfo;
import br.com.paywallet.demo.DemoDtos.DemoSession;
import jakarta.servlet.http.HttpServletRequest;

@RestController
@ConditionalOnProperty(name = "app.demo.enabled", havingValue = "true")
class DemoController {

    private final DemoAccountService accounts;
    private final DemoSeeder seeder;
    private final AuthService auth;
    private final DemoProperties props;

    DemoController(DemoAccountService accounts, DemoSeeder seeder, AuthService auth, DemoProperties props) {
        this.accounts = accounts;
        this.seeder = seeder;
        this.auth = auth;
        this.props = props;
    }

    @GetMapping("/auth/demo")
    DemoInfo info() {
        return new DemoInfo(props.initialBalance(), seeder.contacts());
    }

    /** Opens a throwaway account and signs it in. Its password and PIN are shown only in this response. */
    @PostMapping("/auth/demo")
    ResponseEntity<DemoSession> open(HttpServletRequest request) {
        var credentials = accounts.open(request.getRemoteAddr());
        var tokens = auth.login(credentials.email(), credentials.password(), Device.from(request)).tokens();
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).header("Pragma", "no-cache")
                .body(new DemoSession(tokens, credentials));
    }
}
