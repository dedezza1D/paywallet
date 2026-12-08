package br.com.paywallet.demo;

import java.math.BigDecimal;
import java.util.List;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;

import br.com.paywallet.demo.DemoDtos.Contact;
import br.com.paywallet.feed.Visibility;
import br.com.paywallet.pix.PixKeyService;
import br.com.paywallet.pix.PixKeyType;
import br.com.paywallet.user.User;
import br.com.paywallet.user.UserDtos.CreateUserRequest;
import br.com.paywallet.user.UserRepository;
import br.com.paywallet.user.UserService;
import br.com.paywallet.user.UserType;
import br.com.paywallet.wallet.WalletDtos.TransferRequest;
import br.com.paywallet.wallet.WalletService;

/**
 * Fictional people and a shop for visitors to pay, with a few public transfers so the feed is not empty. Every step
 * is idempotent, so it runs on each start.
 */
@Component
@ConditionalOnProperty(name = "app.demo.enabled", havingValue = "true")
class DemoSeeder implements ApplicationRunner {

    private static final Logger log = LoggerFactory.getLogger(DemoSeeder.class);

    private record Person(String name, String email, UserType type) {
    }

    private record Post(int payer, int payee, String amount, String message) {
    }

    private static final List<Person> PEOPLE = List.of(
            new Person("Bia Moreira", "bia@contacts.demo.invalid", UserType.COMMON),
            new Person("Caio Ramos", "caio@contacts.demo.invalid", UserType.COMMON),
            new Person("Café da Esquina", "cafe@contacts.demo.invalid", UserType.MERCHANT));

    private static final List<Post> POSTS = List.of(
            new Post(0, 1, "42.00", "Pizza night 🍕"),
            new Post(1, 0, "18.50", "Movie tickets 🎬"),
            new Post(0, 2, "9.90", "Morning coffee ☕"));

    private static final BigDecimal BALANCE = new BigDecimal("500.00");

    private final UserRepository userRepository;
    private final UserService users;
    private final WalletService wallet;
    private final PixKeyService pixKeys;
    private final DemoProperties props;

    DemoSeeder(UserRepository userRepository, UserService users, WalletService wallet, PixKeyService pixKeys,
            DemoProperties props) {
        this.userRepository = userRepository;
        this.users = users;
        this.wallet = wallet;
        this.pixKeys = pixKeys;
        this.props = props;
    }

    @Override
    public void run(ApplicationArguments args) {
        if (props.seedOnStartup()) {
            seed();
        }
    }

    void seed() {
        var ids = PEOPLE.stream().map(this::ensure).toList();
        for (int i = 0; i < POSTS.size(); i++) {
            var post = POSTS.get(i);
            // The feed is decoration: an authorizer outage at startup must not keep the app down.
            try {
                wallet.transfer(ids.get(post.payer()), new TransferRequest(new BigDecimal(post.amount()),
                        ids.get(post.payee()), post.message(), Visibility.PUBLIC), "demo-seed-" + i);
            } catch (RuntimeException e) {
                log.warn("Demo transfer {} not seeded: {}", i, e.getMessage());
            }
        }
    }

    List<Contact> contacts() {
        return PEOPLE.stream()
                .flatMap(person -> userRepository.findByEmail(person.email()).stream())
                .map(user -> new Contact(user.getId(), user.getFullName(), user.getEmail()))
                .toList();
    }

    private Long ensure(Person person) {
        Long id = userRepository.findByEmail(person.email()).map(User::getId).orElseGet(() -> users.createVerified(
                new CreateUserRequest(person.name(), person.type() == UserType.COMMON ? DemoIdentity.cpf()
                        : DemoIdentity.cnpj(), person.email(), DemoIdentity.password(), person.type(), true))
                .getId());
        wallet.deposit(id, BALANCE, "demo-seed");
        if (pixKeys.list(id).isEmpty()) {
            pixKeys.register(id, PixKeyType.EMAIL, person.email());
        }
        return id;
    }
}
