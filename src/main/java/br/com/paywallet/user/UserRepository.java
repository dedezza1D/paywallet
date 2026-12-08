package br.com.paywallet.user;

import java.util.Optional;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface UserRepository extends JpaRepository<User, Long> {

    Optional<User> findByEmail(String email);

    Optional<User> findByDocumentIndex(String documentIndex);

    boolean existsByDocumentIndex(String documentIndex);

    boolean existsByEmail(String email);

    @Query(value = "SELECT closed_at IS NOT NULL FROM users WHERE id = :id", nativeQuery = true)
    boolean isClosed(@Param("id") Long id);
}
