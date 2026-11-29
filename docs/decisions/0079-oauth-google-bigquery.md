# ADR 0079 — OAuth Google pour BigQuery

Date : 2026-11-29 · Statut : **acceptée**

## Contexte

Le connecteur BigQuery doit employer les identifiants personnels sans cache extérieur au coffre Atlas. Le client Google « application de bureau » comporte un secret.

## Décision

Le point d'accès déclare `oauth_client_id` dans le dépôt de l'espace. Chaque utilisateur saisit une fois le `client_secret` ; il reste en mémoire pendant l'autorisation puis rejoint les jetons dans le coffre local de cet utilisateur et de cet espace. Il est conservé au renouvellement et supprimé à la révocation. Le dépôt, les réponses et les journaux ne le contiennent pas.

Le secret conservé n'est réutilisé que pour le même hôte et le même identifiant de client. Si le référent change `oauth_client_id`, une nouvelle saisie est nécessaire et le résumé indique que le secret du nouveau client est inconnu.

Une étape ultérieure pourra ajouter un client Skifer Atlas dans la build, comme repli si le point n'en déclare pas ; `client_for` est le point d'extension, sans repli aujourd'hui. Les identifiants gcloud et ADC sont écartés : leurs jetons vivent hors du coffre Atlas.

Les points d'entrée sont fixes : `https://accounts.google.com/o/oauth2/v2/auth`, `https://oauth2.googleapis.com/token` et `https://oauth2.googleapis.com/revoke`. Seul un point en boucle locale emploie ces chemins sur son propre hôte, pour le faux serveur. PKCE S256 et state protègent le retour sur `http://localhost:<port>` ; l'écoute est limitée à 127.0.0.1. Un client Google « application de bureau » accepte les retours en boucle locale. La portée est `https://www.googleapis.com/auth/bigquery`, avec `access_type=offline` et `prompt=consent`.

## Résultat et limites

Aucun essai n'a tourné contre Google. Il reste à éprouver un véritable client de bureau, l'enregistrement du retour local, le consentement et la délivrance et révocation du jeton de rafraîchissement, ainsi que les éventuelles contraintes de vérification Google de la portée.
