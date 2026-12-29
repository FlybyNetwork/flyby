#!/bin/sh
# Starts a member of a session's council on an Ubuntu server with an Intel or AMD processor, or updates the one that is there. As root:
#   curl -fsSL https://raw.githubusercontent.com/FlybyNetwork/flyby/main/live/member.sh | sh -s -- --by "Your name"
# What follows the -- goes to the member. With only --key it makes the disk and the key, prints the key and starts nothing. In front of sh:
#   GB=150         the size of its disk, which it never outgrows. Unless told, all that is free but 20 GB
#   SESSION=…      another session than the public one in Europe
#   NAME=…         another name for its container and its folder
#   IMAGE=…        a file made by docker save, or an image that is on this machine, instead of building one
# Its blocks are on a disk of their own, a file with XFS in it: each block is two small files, and ext4 takes only so many in a folder.
set -eu
NAME=${NAME:-flyby-member} SESSION=${SESSION:-https://session.flyby.network} IMAGE=${IMAGE:-}
disk=/srv/$NAME
img=$disk.img
no() { echo "$1" >&2; exit 1; }
[ "$(id -u)" = 0 ] || no "Run it as root, with sudo"
[ "$(uname -m)" = x86_64 ] || no "It needs an Intel or AMD processor"
[ "$(awk '/^MemTotal/ { print int($2 / 1e6) }' /proc/meminfo)" -ge 7 ] || no "It needs 8 GB of memory"

wanted="xfsprogs git"
command -v docker > /dev/null || wanted="$wanted docker.io docker-buildx"
apt-get update -q > /dev/null
# A new server is often still updating itself.
DEBIAN_FRONTEND=noninteractive NEEDRESTART_SUSPEND=1 apt-get -o DPkg::Lock::Timeout=600 install -yq $wanted > /dev/null

if [ ! -f "$img" ]; then
  [ ! -L "$img" ] || no "$img leads to $(readlink "$img"), which isn't there"
  free=$(df -BG --output=avail /srv | tail -1 | tr -dc 0-9)
  GB=${GB:-$((free - 20))}
  [ "$GB" -ge 20 ] || no "Only $free GB of disk are free"
  [ "$free" -ge $((GB + 10)) ] || no "Only $free GB of disk are free, and 10 have to stay so"
  # Made under another name, so that one that was stopped halfway is made again.
  rm -f "$img.new"
  fallocate -l "${GB}G" "$img.new"
  # Without -K it gives the space back, and rmapbt would take 7% of it.
  mkfs.xfs -q -K -m rmapbt=0 -b size=1024 "$img.new"
  mv "$img.new" "$img"
fi
# It stays root's: if the disk is missing at a start, the member can't begin again with an empty folder and a new key.
mkdir -p "$disk"
# Ubuntu's weekly trim would give what is still empty back to the server.
grep -q " $disk " /etc/fstab || echo "$img $disk xfs loop,noatime,nofail,X-fstrim.notrim 0 0" >> /etc/fstab
systemctl daemon-reload
mountpoint -q "$disk" || mount "$disk"
chown 1000:1000 "$disk"
docker volume inspect "$NAME" > /dev/null 2>&1 || docker volume create -d local -o type=none -o o=bind -o "device=$disk" "$NAME" > /dev/null
[ "$(docker volume inspect -f '{{.Options.device}}' "$NAME")" = "$disk" ] || no "There is a volume $NAME already that is not on $disk. If a member ran in it, its key is there, so don't delete it"

if [ -f "$IMAGE" ]; then
  IMAGE=$(docker load -qi "$IMAGE" | sed 's/^Loaded image: //')
elif [ -z "$IMAGE" ]; then
  echo "Building the member. This takes a few minutes"
  IMAGE=$(docker build -q -f live/member.Dockerfile https://github.com/FlybyNetwork/flyby.git)
fi
if [ "$*" = --key ]; then
  echo "This member's key: $(docker run --rm -v "$NAME:/data" "$IMAGE" --key)"
  exit
fi
docker stop -t 60 "$NAME" > /dev/null 2>&1 || true
docker rm "$NAME" > /dev/null 2>&1 || true
# Beside a session, that goes first.
docker run -d --name "$NAME" --init --restart unless-stopped --cpu-shares 512 --oom-score-adj 200 -v "$NAME:/data" "$IMAGE" --session "$SESSION" "$@" > /dev/null
df -h --output=avail "$disk" | tail -1 | awk '{ print "Its disk has " $1 "B free" }'
for _ in 1 2 3 4 5 6 7 8 9 10; do
  if docker logs "$NAME" 2>&1 | grep "This member's key"; then break; fi
  sleep 3
done
echo "To read what it says: docker logs -f $NAME"
