# Installs Foreman into the Herdr app home (~/.config/herdr-app): its mods, herdr-annotator,
# the layout preview and the helper where the annotator mod looks for it. Your projects
# (foreman.json) are personal config and stay yours.
# Mods are copied, not linked: Herdr refuses mod files that resolve outside the app home, and a
# Home Manager link resolves into the Nix store. Each switch replaces the copies (edit the repo).
# The layout file is copied only when the repo's copy changes: Herdr writes your clicks (and
# Foreman the Changes panel's checkout) into it.
self:
{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.programs.herdr-foreman;
  system = pkgs.stdenv.hostPlatform.system;
  appHome = "${config.xdg.configHome}/herdr-app";
  layout = "${self}/layouts/foreman.json";
  stamp = "${config.xdg.stateHome}/herdr-foreman/layout-source";
  # Herdr writes its API typings into mod folders; --exclude keeps --delete off them.
  sync = from: to: ''
    run mkdir -p "${to}"
    run ${lib.getExe pkgs.rsync} -rL --delete --chmod=Du=rwx,Dgo=rx,Fu=rw,Fgo=r --exclude gpui-kit.d.ts "${from}/" "${to}/"
  '';
in
{
  options.programs.herdr-foreman = {
    enable = lib.mkEnableOption "the Foreman layout for the Herdr app";

    annotator = {
      helper = lib.mkOption {
        type = lib.types.package;
        default = self.packages.${system}.herdr-annotator;
        description = "The herdr-annotator helper.";
      };
      mod = lib.mkOption {
        type = lib.types.package;
        default = self.packages.${system}.herdr-annotator-mod;
        description = "The herdr-annotator mod folder.";
      };
    };
  };

  config = lib.mkIf cfg.enable {
    home.file.".local/bin/herdr-annotator".source = lib.getExe cfg.annotator.helper;

    home.activation.herdrForeman = lib.hm.dag.entryAfter [ "linkGeneration" ] ''
      ${sync cfg.annotator.mod "${appHome}/mods/annotator"}
      ${sync "${self}/mods/foreman" "${appHome}/mods/foreman"}
      ${sync "${self}/mods/foreman-tabs" "${appHome}/mods/foreman-tabs"}
      ${sync "${self}/foreman" "${appHome}/foreman"}
      run install -m 644 "${self}/layouts/foreman.svg" "${appHome}/layouts/foreman.svg"
      if [ "$(readlink "${stamp}" 2>/dev/null)" != "${layout}" ]; then
        run mkdir -p "$(dirname "${stamp}")"
        run install -m 644 "${layout}" "${appHome}/layouts/foreman.json"
        run ln -sfn "${layout}" "${stamp}"
      fi
    '';
  };
}
