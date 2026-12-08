package br.com.paywallet.auth;

import jakarta.servlet.http.HttpServletRequest;

/** The device a sign-in comes from, as told by the app's {@code X-Device-Id} or else the browser's user agent. */
public record Device(String deviceId, String userAgent, String ip) {

    public static Device from(HttpServletRequest request) {
        return new Device(request.getHeader("X-Device-Id"), request.getHeader("User-Agent"), request.getRemoteAddr());
    }
}
