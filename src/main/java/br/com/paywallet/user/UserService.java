package br.com.paywallet.user;

import java.time.Clock;
import java.util.List;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import br.com.paywallet.crypto.FieldCipher;
import br.com.paywallet.exception.BusinessException;
import br.com.paywallet.exception.NotFoundException;
import br.com.paywallet.external.MailQuota;
import br.com.paywallet.ledger.LedgerService;
import br.com.paywallet.user.UserDtos.CreateUserRequest;
import br.com.paywallet.user.UserDtos.UserResponse;

@Service
public class UserService {

    private final UserRepository repository;
    private final PasswordEncoder passwordEncoder;
    private final LedgerService ledger;
    private final ApplicationEventPublisher events;
    private final FieldCipher cipher;
    private final MailQuota mailQuota;
    private final String termsVersion;
    private final Clock clock;

    public UserService(UserRepository repository, PasswordEncoder passwordEncoder, LedgerService ledger,
                       ApplicationEventPublisher events, FieldCipher cipher, MailQuota mailQuota,
                       @Value("${app.legal.terms-version}") String termsVersion, Clock clock) {
        this.repository = repository;
        this.passwordEncoder = passwordEncoder;
        this.ledger = ledger;
        this.events = events;
        this.cipher = cipher;
        this.mailQuota = mailQuota;
        this.termsVersion = termsVersion;
        this.clock = clock;
    }

    @Transactional
    public UserResponse create(CreateUserRequest req) {
        var email = validate(req);
        String documentIndex = cipher.blindIndex(req.document());
        if (repository.existsByDocumentIndex(documentIndex)) {
            throw new BusinessException("Document already registered");
        }
        if (repository.existsByEmail(email)) {
            throw new BusinessException("Email already registered");
        }
        return UserResponse.from(persist(req, email, documentIndex, passwordEncoder.encode(req.password())));
    }

    /**
     * Public sign-up. It answers the same whether or not the email or the document is taken, so it cannot be used to
     * find out who is a customer; the owner of the existing account is told by email instead.
     */
    @Transactional
    public void register(CreateUserRequest req) {
        var email = validate(req);
        mailQuota.checkAvailable();
        String documentIndex = cipher.blindIndex(req.document());
        // Hashed on both paths, so the response time does not give the answer away.
        String passwordHash = passwordEncoder.encode(req.password());
        var byEmail = repository.findByEmail(email);
        var existing = byEmail.or(() -> repository.findByDocumentIndex(documentIndex));
        if (existing.isPresent()) {
            events.publishEvent(new SignupOnExistingAccountEvent(existing.get().getId(), byEmail.isPresent()));
            return;
        }
        persist(req, email, documentIndex, passwordHash);
    }

    private static String validate(CreateUserRequest req) {
        if (req.type() == UserType.COMMON && !Documents.isValidCpf(req.document())) {
            throw new BusinessException("Individual users must register with a valid CPF");
        }
        if (req.type() == UserType.MERCHANT && !Documents.isValidCnpj(req.document())) {
            throw new BusinessException("Merchants must register with a valid CNPJ");
        }
        var email = req.email().toLowerCase();
        PasswordPolicy.check(req.password(), email, req.document());
        return email;
    }

    /** For accounts the server opens on its own, such as demo visitors: already verified, so no code is emailed. */
    @Transactional
    public User createVerified(CreateUserRequest req) {
        var email = validate(req);
        String documentIndex = cipher.blindIndex(req.document());
        if (repository.existsByDocumentIndex(documentIndex) || repository.existsByEmail(email)) {
            throw new BusinessException("Document or email already registered");
        }
        var user = open(req, email, documentIndex, passwordEncoder.encode(req.password()));
        user.verifyEmail(clock.instant());
        return user;
    }

    private User persist(CreateUserRequest req, String email, String documentIndex, String passwordHash) {
        var user = open(req, email, documentIndex, passwordHash);
        events.publishEvent(new UserRegisteredEvent(user.getId(), user.getEmail()));
        return user;
    }

    private User open(CreateUserRequest req, String email, String documentIndex, String passwordHash) {
        var newUser = new User(req.fullName(), req.document(), documentIndex, email, passwordHash, req.type());
        newUser.acceptTerms(termsVersion, clock.instant());
        var user = repository.save(newUser);
        ledger.openUserWallet(user.getId());
        return user;
    }

    @Transactional(readOnly = true)
    public User get(Long id) {
        return repository.findById(id).orElseThrow(() -> NotFoundException.user(id));
    }

    /** Reads the row, so it sees a closure committed after the user was loaded. */
    public boolean isClosed(Long id) {
        return repository.isClosed(id);
    }

    @Transactional(readOnly = true)
    public UserResponse findById(Long id) {
        return UserResponse.from(get(id));
    }

    @Transactional(readOnly = true)
    public List<UserResponse> findAll() {
        return repository.findAll().stream().map(UserResponse::from).toList();
    }
}
