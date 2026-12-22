# herdr-annotator (https://github.com/jakub-tucek/herdr-annotator): Foreman's Changes panel.
# Upstream installs with scripts/install.py into ~/.local and updates itself; here Nix builds
# the helper and a mod copy whose updater runs from the store.
{
  lib,
  rustPlatform,
  runCommand,
  git,
  python3,
  src,
}:
let
  version = (lib.importTOML "${src}/Cargo.toml").package.version;
in
{
  helper = rustPlatform.buildRustPackage {
    pname = "herdr-annotator";
    inherit version src;
    cargoLock.lockFile = "${src}/Cargo.lock";
    # Foreman agents start at the project root, which holds the checkouts but isn't one; the
    # stock helper refuses to send them reviews ("not a git repository"). Accept an agent whose
    # folder contains the reviewed checkout.
    patches = [ ./annotator-review-target.patch ];
    # The tests' fake gh/hc scripts start with /usr/bin/env, which the sandbox lacks.
    postPatch = ''
      substituteInPlace tests/github.rs tests/ordering.rs tests/reviews.rs \
        --replace-fail '#!/usr/bin/env python3' '#!${python3}/bin/python3'
    '';
    # These run their fake agents with PATH=/usr/bin:/bin, empty in the sandbox.
    checkFlags = [
      "--skip=ordering_finds_installed_opencode_with_a_desktop_path"
      "--skip=pi_receives_its_installed_node_path_through_core_with_a_desktop_path"
    ];
    nativeCheckInputs = [
      git
      python3
    ];
    meta.mainProgram = "herdr-annotator";
  };

  # The mod runs its updater as `python3 ~/.local/share/herdr-annotator/update.py` and closes
  # its editors until that answers. Point it at the store copy and a store python: without an
  # install receipt it reports nothing to update, so upgrades come from the flake input.
  # `follow: "<key>"` in its props reads what to review from that shared value: new props restart
  # the mod and drop unsaved comments, a new location makes it keep them per checkout and tab.
  # The window patch draws only the rows near the viewport: upstream draws them all, which for a
  # few hundred lines takes longer than Herdr lets a render run ("could not be re-rendered").
  mod = runCommand "herdr-annotator-mod-${version}" { } ''
    cp -r ${src}/mods/annotator $out
    chmod -R u+w $out
    patch -d $out -p1 < ${./annotator-window.patch}
    cp ${./annotator-window.js} $out/window.js
    substituteInPlace $out/main.js \
      --replace-fail 'const fixed = props();' 'const fixed = props()?.follow ? shared(props().follow) : props();' \
      --replace-fail '`''${home()}/.local/share/herdr-annotator/update.py`' '"${src}/scripts/update.py"'
    substituteInPlace $out/updates.js \
      --replace-fail 'exec("python3",' 'exec("${python3}/bin/python3",'
  '';
}
