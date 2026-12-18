{
  description = "Foreman: a Herdr app layout for driving coding agents";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    herdr-annotator = {
      url = "github:jakub-tucek/herdr-annotator";
      flake = false;
    };
  };

  outputs =
    {
      self,
      nixpkgs,
      herdr-annotator,
    }:
    let
      systems = [
        "x86_64-linux"
        "aarch64-linux"
      ];
      forSystems = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
    in
    {
      packages = forSystems (
        pkgs:
        let
          annotator = pkgs.callPackage ./nix/annotator.nix { src = herdr-annotator; };
        in
        {
          herdr-annotator = annotator.helper;
          herdr-annotator-mod = annotator.mod;
        }
      );

      checks = forSystems (pkgs: {
        foreman-model = pkgs.runCommand "foreman-model-test" { nativeBuildInputs = [ pkgs.bun ]; } ''
          cp -r ${self}/mods/foreman foreman
          cd foreman
          bun test test
          touch $out
        '';
      });

      homeManagerModules.default = import ./nix/home-manager.nix self;

      formatter = forSystems (pkgs: pkgs.nixfmt);
    };
}
