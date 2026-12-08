package br.com.paywallet.user;

import java.util.Optional;

import org.springframework.data.jpa.repository.JpaRepository;

public interface UserRepository extends JpaRepository<User, Long> {

    Optional<User> findByEmail(String email);

    Optional<User> findByDocumentIndex(String documentIndex);

    boolean existsByDocumentIndex(String documentIndex);

    boolean existsByEmail(String email);
}
