# Installs Foreman into the Herdr app home (~/.config/herdr-app): its mods and herdr-annotator
# as links, and the helper where the annotator mod looks for it. Your projects (foreman.json)
# are personal config and stay yours.
# The layout file is copied, not linked: Herdr writes your clicks (and Foreman the Changes
# panel's checkout) into it. A new Foreman version replaces it; until then it stays yours.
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
  appHome = "herdr-app";
  link = path: {
    source = "${self}/${path}";
    recursive = true;
    # The first install replaces hand-made copies of these files.
    force = true;
  };
  layout = "${self}/layouts/foreman.json";
  stamp = "${config.xdg.stateHome}/herdr-foreman/layout-source";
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

    xdg.configFile = {
      "${appHome}/mods/annotator" = {
        source = cfg.annotator.mod;
        recursive = true;
      };
      "${appHome}/mods/foreman" = link "mods/foreman";
      "${appHome}/mods/foreman-tabs" = link "mods/foreman-tabs";
      "${appHome}/foreman" = link "foreman";
      "${appHome}/layouts/foreman.svg" = {
        source = "${self}/layouts/foreman.svg";
        force = true;
      };
    };

    home.activation.herdrForemanLayout = lib.hm.dag.entryAfter [ "writeBoundary" ] ''
      if [ "$(readlink "${stamp}" 2>/dev/null)" != "${layout}" ]; then
        run mkdir -p "${config.xdg.configHome}/${appHome}/layouts" "$(dirname "${stamp}")"
        run install -m 644 "${layout}" "${config.xdg.configHome}/${appHome}/layouts/foreman.json"
        run ln -sfn "${layout}" "${stamp}"
      fi
    '';
  };
}
