import Foundation
import Security
import Network
import ChimeCore

enum POCIdentity {
    static let label = "Chime Helper POC Loopback Leaf Phase2C20261006"
    static func load(label: String) throws -> SecIdentity {
        var keychain: SecKeychain?
        let path = NSHomeDirectory() + "/Library/Keychains/login.keychain-db"
        let openStatus = SecKeychainOpen(path, &keychain)
        guard openStatus == errSecSuccess, let keychain else {
            throw POCError("TLS identity unavailable: login Keychain status=\(openStatus)")
        }
        let query: [String: Any] = [
            kSecClass as String: kSecClassCertificate,
            kSecAttrLabel as String: label,
            kSecMatchSearchList as String: [keychain],
            kSecMatchLimit as String: kSecMatchLimitAll,
            kSecReturnRef as String: true
        ]
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        guard status == errSecSuccess, let certificates = result as? [SecCertificate], certificates.count == 1 else {
            throw POCError("TLS identity unavailable: exact certificate label must match once; status=\(status)")
        }
        var identity: SecIdentity?
        let identityStatus = SecIdentityCreateWithCertificate(keychain, certificates[0], &identity)
        guard identityStatus == errSecSuccess, let identity else {
            throw POCError("TLS identity unavailable: associated private key status=\(identityStatus)")
        }
        return identity
    }
    static func parameters(identity: SecIdentity, port: UInt16) throws -> NWParameters {
        guard let localIdentity = sec_identity_create(identity) else {
            throw POCError("TLS identity unavailable: sec_identity_create failed")
        }
        let tls = NWProtocolTLS.Options()
        sec_protocol_options_set_min_tls_protocol_version(tls.securityProtocolOptions, .TLSv12)
        sec_protocol_options_set_local_identity(tls.securityProtocolOptions, localIdentity)
        let parameters = NWParameters(tls: tls, tcp: NWProtocolTCP.Options())
        parameters.requiredLocalEndpoint = .hostPort(host: NWEndpoint.Host("127.0.0.1"), port: NWEndpoint.Port(rawValue: port)!)
        return parameters
    }
}
