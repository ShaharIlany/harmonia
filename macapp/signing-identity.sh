#!/bin/bash
# Prints the name of the code signing identity Harmonia is signed with, and makes it first if the login keychain
# doesn't have it: a self-signed "Harmonia Local Signing" certificate, made once and kept. macOS keys privacy
# permissions (and the Dock) on the signature's designated requirement. An ad hoc signature makes it the build's own
# hash, which is new on every build, so every update looked like a new app and asked for its permissions again.
# With this certificate the requirement is the bundle id plus this certificate, which never changes.
# Prints "-" (ad hoc) when the certificate can't be made, with the reason on stderr.
# On CI it prints "-" without touching a keychain: a runner's keychain can wait for a click that nobody will give, which
# hung the v2.1.41 release build for 45 minutes. Installed apps sign the downloaded build themselves (updates.ts).
set -u
if [ -n "${CI:-}${GITHUB_ACTIONS:-}" ]; then echo "-"; exit 0; fi
NAME="Harmonia Local Signing"
KEYCHAIN="$HOME/Library/Keychains/login.keychain-db"
# macOS has no timeout(1): perl's alarm ends a command that waits for a keychain prompt.
limit() { perl -e 'alarm shift; exec @ARGV or exit 127' "$@"; }
have() { limit 20 security find-certificate -c "$NAME" "$KEYCHAIN" >/dev/null 2>&1; }

if ! have; then
  DIR="$(mktemp -d)"
  trap 'rm -rf "$DIR"' EXIT
  PASS="$(openssl rand -hex 12)"
  # A config file rather than -addext, which LibreSSL (/usr/bin/openssl) doesn't have. The PKCS12 file uses the old
  # algorithms because macOS can't read what OpenSSL 3 and later write by default.
  printf '[req]\ndistinguished_name=dn\nprompt=no\nx509_extensions=ext\n[dn]\nCN=%s\n[ext]\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=critical,codeSigning\n' "$NAME" > "$DIR/req.cnf"
  if openssl req -x509 -newkey rsa:2048 -nodes -days 36500 -config "$DIR/req.cnf" \
       -keyout "$DIR/k.pem" -out "$DIR/c.pem" >/dev/null 2>&1 \
     && openssl pkcs12 -export -certpbe PBE-SHA1-3DES -keypbe PBE-SHA1-3DES -macalg sha1 -inkey "$DIR/k.pem" -in "$DIR/c.pem" -out "$DIR/c.p12" -passout "pass:$PASS" >/dev/null 2>&1 \
     && limit 30 security import "$DIR/c.p12" -k "$KEYCHAIN" -P "$PASS" -T /usr/bin/codesign >/dev/null 2>&1; then
    echo "› made the signing certificate \"$NAME\" in the login keychain" >&2
  else
    echo "  ! couldn't make the signing certificate \"$NAME\": signing ad hoc, so permissions are asked again after each update" >&2
    echo "-"; exit 0
  fi
fi
echo "$NAME"
