#!/bin/sh
set -eu

umask 077
mkdir -p "$1"
openssl req -x509 -newkey rsa:2048 -noenc -days 1 -config /dev/null \
  -subj '/CN=127.0.0.1' -addext 'subjectAltName=IP:127.0.0.1' \
  -keyout "$1/key.pem" -out "$1/cert.pem"
