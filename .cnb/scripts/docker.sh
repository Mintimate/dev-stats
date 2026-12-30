#!/bin/sh
set -eu

fail() { echo "$*" >&2; exit 1; }
printf '%s\n' "$CNB_BRANCH" | grep -Eq '^docker-v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-rc\.[0-9]+)?$' ||
  fail 'Expected docker-vX.Y.Z or docker-vX.Y.Z-rc.N'
version=${CNB_BRANCH#docker-v}
repo="$CNB_DOCKER_REGISTRY/$CNB_REPO_SLUG_LOWERCASE"
image="$repo:$version"

case "$1" in
  publish)
    docker build --platform linux/amd64 --build-arg VERSION="$version" \
      --build-arg REVISION="$CNB_COMMIT" -t "$image" .
    cid=$(docker run -d --network none --read-only --tmpfs /app/data:uid=1000,gid=1000,mode=0700 --cap-drop ALL "$image")
    trap 'docker rm -f "$cid" >/dev/null' EXIT
    for attempt in $(seq 1 45); do
      state=$(docker inspect --format '{{.State.Health.Status}}' "$cid")
      [ "$state" != starting ] && break
      sleep 1
    done
    [ "$state" = healthy ] || fail 'Container failed its health check'
    docker push "$image"
    case "$version" in
      *-rc.*) exit 0 ;;
      *) docker tag "$image" "$repo:latest"; docker push "$repo:latest" ;;
    esac
    ;;
  verify)
    [ "$CNB_EVENT" = tag_deploy.production ] && [ "$tag_name" = "$CNB_BRANCH" ] ||
      fail 'Select the matching production tag'
    case "$version" in *-*) fail 'Only stable versions can be deployed' ;; esac
    docker pull --platform linux/amd64 "$image"
    actual=$(docker image inspect --format '{{.Os}}/{{.Architecture}} {{index .Config.Labels "org.opencontainers.image.version"}} {{index .Config.Labels "org.opencontainers.image.revision"}}' "$image")
    [ "$actual" = "linux/amd64 $version $CNB_COMMIT" ] || fail 'Unexpected platform, version or commit'
    # A mutable tag must not replace the verified image between the two stages.
    digest=$(docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$image" |
      awk -F@ -v repo="$repo" '$1 == repo { print $2; exit }')
    printf '%s\n' "$digest" | grep -Eq '^sha256:[a-f0-9]{64}$' || fail 'Missing image digest'
    echo "##[set-output image_tag=$version@$digest]"
    ;;
  *) fail 'Expected publish or verify' ;;
esac
