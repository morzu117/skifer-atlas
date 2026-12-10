# ADR 0095 — Certificat macOS auto-signé stable, pour que le trousseau garde ses autorisations

Date : 2026-12-10 · Statut : **acceptée** · Complète l'ADR 0081

## Contexte

Pendant la recette de la 0.2.9, macOS a redemandé sans cesse le mot de passe du trousseau :
« skifer-atlas-server veut utiliser vos informations confidentielles gardées dans
« skifer-atlas » ». Cela arrivait même après « Toujours autoriser ».

Il y a deux causes :
- **Signature ad hoc (ADR 0081).** Le trousseau retient l'exigence désignée de l'application.
  Sans certificat, cette exigence est l'empreinte du binaire (`cdhash`), qui change à chaque
  version. Chaque mise à jour efface donc les « Toujours autoriser ». Les versions 0.2.5 à 0.2.9
  ont été publiées en quatre jours.
- **Une autorisation par élément.** Le coffre range un élément par espace et par point d'accès,
  et découpe un jeton long en plusieurs éléments. Il faut donc une autorisation par élément.

Le certificat Apple Developer ID, payant, n'est pas pris pour l'instant.

## Décision

- **macOS sans certificat Apple : signature par un certificat auto-signé, toujours le même.**
  Le certificat s'appelle « Skifer Atlas Self-Signed » et vaut pour la signature de code
  (10 ans). Il est passé par deux secrets du dépôt : `MACOS_SELF_SIGNED_CERTIFICATE` (p12 en
  base64) et `MACOS_SELF_SIGNED_PASSWORD`.
- **Signature dans la CI.** Le workflow importe le certificat dans un trousseau temporaire,
  ajouté à la liste de recherche, puis le supprime en fin de job. Tauri reçoit seulement le nom
  de l'identité (`signingIdentity`) et signe l'app et le serveur figé avec `codesign`.
  `APPLE_CERTIFICATE` ne convient pas : Tauri n'y retient que les identités approuvées.
- **Vérification.** Après le build, le workflow vérifie que l'exigence désignée de l'app et du
  serveur figé nomme bien l'empreinte du certificat, et non un `cdhash`. Le test de fumée lance
  l'app signée avec le runtime renforcé et les exceptions de `entitlements.plist`.
- **Ce n'est pas une signature vérifiée.** Gatekeeper refuse toujours l'app, et le nom de
  l'installateur garde `_non-signe` (ADR 0081). Les notes de release précisent que l'app est
  auto-signée.
- **Sans le secret**, le workflow revient à la signature ad hoc et l'annonce par un avertissement.
- **Conservation.** Hors du dépôt, sur le poste du propriétaire, dans
  `~/.skifer-atlas-signature/`, avec des droits restreints. Un nouveau certificat ferait
  redemander toutes les autorisations une dernière fois.

## Conséquences

- Avec la première version auto-signée, chaque élément déjà au trousseau demande encore une
  autorisation : ses droits visent les anciens binaires ad hoc. Ensuite, « Toujours autoriser »
  tient d'une version à l'autre. Un élément créé par l'app elle-même ne demande rien.
- Le nombre d'éléments par point d'accès reste le même. S'il gêne encore, regrouper les jetons
  sous une seule clé maîtresse au trousseau fera l'objet d'une décision à part.

## Écarté

- **Apple Developer ID** (payant) : il apporterait aussi la notarisation, mais Atlas reste pour
  l'instant à l'usage du propriétaire. La CI le prend en charge dès que les secrets `APPLE_*`
  existent, et il passe alors avant le certificat auto-signé.
- **Faire approuver le certificat sur le runner** : `codesign` signe avec une identité non
  approuvée, et l'approbation n'apporte rien au trousseau de l'utilisateur.
