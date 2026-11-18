#!/usr/bin/env bash
# Read-only capacity/provenance check on the existing IMBC Azure dev VM.
set -Eeuo pipefail
export LC_ALL=C
[[ "$EUID" == 0 && "$(hostname -s)" == imbc-dev ]]

docker_local=(docker --host unix:///run/docker.sock)
one_compose_container() {
  local id
  id=$("${docker_local[@]}" ps --no-trunc --quiet \
    --filter label=com.docker.compose.project=imbc \
    --filter "label=com.docker.compose.service=$1")
  [[ "$id" =~ ^[[:xdigit:]]{64}$ ]] || return 1
  printf '%s\n' "$id"
}

pg_id=$(one_compose_container postgres)
rustfs_id=$(one_compose_container rustfs)
[[ "$pg_id" != "$rustfs_id" ]]
mount_format='{{range .Mounts}}{{if and (eq .Destination "/data") (eq .Type "volume")}}{{println .Name}}{{end}}{{end}}'
data_volume=$("${docker_local[@]}" inspect --type container --format "$mount_format" "$rustfs_id")
[[ "$data_volume" =~ ^[[:alnum:]_.-]+$ ]]
[[ "$("${docker_local[@]}" volume inspect --format '{{.Driver}}|{{len .Options}}' "$data_volume")" == 'local|0' ]]
mount_dir=$("${docker_local[@]}" volume inspect --format '{{.Mountpoint}}' "$data_volume")
docker_root=$("${docker_local[@]}" info --format '{{.DockerRootDir}}')
[[ "$docker_root" = /* && -d "$mount_dir" && "$(realpath -- "$mount_dir")" == "$docker_root/volumes/$data_volume/_data" ]]

pg_version=$("${docker_local[@]}" exec "$pg_id" pg_dump --version)
allocated=$(timeout 12s nice -n 15 du -sx -B1 -- "$mount_dir" | cut -f1)
apparent=$(timeout 12s nice -n 15 du -sx -B1 --apparent-size -- "$mount_dir" | cut -f1)
free_mib=$(df -m --output=avail -- "$mount_dir" | awk 'NR==2 {print $1}')
tar_version=$(tar --version | sed -n '1p')
k3s_state=$(systemctl is-active k3s.service || true)
[[ "$pg_version" == 'pg_dump (PostgreSQL) '* && "$tar_version" == 'tar (GNU tar) '* ]]
for n in "$allocated" "$apparent" "$free_mib"; do [[ "$n" =~ ^[0-9]+$ ]]; done
[[ "$(one_compose_container postgres)" == "$pg_id" && "$(one_compose_container rustfs)" == "$rustfs_id" ]]
[[ "$("${docker_local[@]}" inspect --type container --format "$mount_format" "$rustfs_id")" == "$data_volume" ]]

printf 'mode=observation_only\ncompose_pg_tools=%s\ncompose_rustfs_volume_allocated_bytes=%s\n' "$pg_version" "$allocated"
printf 'compose_rustfs_volume_apparent_bytes=%s\ncompose_mount_free_mib=%s\nk3s_service=%s\nhost_tar=%s\n' "$apparent" "$free_mib" "$k3s_state" "$tar_version"
