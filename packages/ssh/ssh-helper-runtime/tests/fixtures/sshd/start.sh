#!/bin/sh
set -eu
ssh-keygen -q -t ed25519 -N '' -f /etc/ssh/ssh_host_ed25519_key
install -d -m 700 -o artifork -g artifork /home/artifork/.ssh
install -m 600 -o artifork -g artifork /fixture-key.pub /home/artifork/.ssh/authorized_keys
install -d -m 700 -o artifork -g artifork /home/artifork/workspace
exec /usr/sbin/sshd -D -e -f /etc/ssh/sshd_config
