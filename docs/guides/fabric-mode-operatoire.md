# Mode opératoire — connecter Atlas à Microsoft Fabric

À l'attention de l'administrateur Microsoft (Entra ID) du client et de l'utilisateur d'Atlas. Il se fait **une fois par tenant**, en 10 minutes environ. Rien de secret n'est échangé : les identifiants demandés sont publics.

Atlas interroge Fabric avec **les droits de l'utilisateur**. Il se connecte au point de terminaison SQL du Warehouse ou du Lakehouse (protocole TDS, port 1433), avec une connexion Microsoft (OAuth Entra ID) ouverte dans le navigateur. Atlas ne demande aucun mot de passe et n'utilise aucun compte technique.

## 1. Prérequis

- Un compte Microsoft Entra ID qui a accès au workspace Fabric, au moins avec le rôle **Viewer**.
- Le **port 1433 sortant** ouvert entre le poste et `*.datawarehouse.fabric.microsoft.com` et `*.pbidedicated.windows.net`. Fabric redirige la connexion vers ce second domaine.
- Pour les étapes 2 et 3 : un compte qui peut inscrire une application dans Entra ID, et, si le tenant n'a jamais utilisé Azure SQL, un administrateur.

## 2. Inscrire l'application Atlas dans le tenant

Dans `portal.azure.com` › **Microsoft Entra ID** › **Inscriptions d'applications** :

1. **Nouvelle inscription** : nom « Skifer Atlas », « Comptes dans cet annuaire d'organisation uniquement », sans URI de redirection à cette étape. Cliquez sur « S'inscrire ».
2. **Authentification** › « Ajouter une plateforme » › **Applications mobiles et de bureau** › URI personnalisée `http://localhost` › « Configurer ». Ne choisissez ni « Web » ni « Application monopage ».
3. Toujours dans **Authentification**, sous « Paramètres avancés » : mettez **« Autoriser les flux clients publics » à Oui**, puis cliquez sur « Enregistrer ».
4. **Autorisations d'API** › « Ajouter une autorisation » › onglet **« API utilisées par mon organisation »** › **Azure SQL Database** › « Autorisations déléguées » › cochez **`user_impersonation`** › « Ajouter une autorisation ».
   - Si « Azure SQL Database » n'apparaît pas, passez d'abord à l'étape 3, puis revenez ici.
5. Si votre politique de consentement l'exige, cliquez sur **« Accorder un consentement d'administrateur pour … »**. Sinon, chaque utilisateur consentira lui-même à sa première connexion : la permission est de type « utilisateur ».
6. Dans **Vue d'ensemble**, notez l'**ID d'application (client)** et l'**ID de l'annuaire (locataire)**.

## 3. Créer le principal de service Azure SQL Database (une fois, si nécessaire)

Un tenant qui n'a jamais utilisé Azure SQL ne connaît pas l'application Microsoft « Azure SQL Database ». La connexion échoue alors avec :

> AADSTS650052: The app is trying to access a service '022907d3-0f1b-48f7-badc-1ba6abab6d66'(Azure SQL Database) that your organization … lacks a service principal for.

Un administrateur la crée en ouvrant **Cloud Shell** (icône `>_` en haut du portail Azure, en Bash ou en PowerShell, avec une session éphémère), puis en lançant :

```
az ad sp create --id 022907d3-0f1b-48f7-badc-1ba6abab6d66
```

La réponse JSON contient `"displayName": "Azure SQL Database"`. Si le principal existe déjà, la commande le signale, et c'est bon aussi.

## 4. Trouver le serveur et la base dans Fabric

- **Serveur SQL** : dans le Warehouse ou le Lakehouse, ouvrez « Paramètres » › « Point de terminaison SQL », ou « Copier la chaîne de connexion SQL ». Le nom se termine par `.datawarehouse.fabric.microsoft.com`.
- **Base** : c'est le **nom du Warehouse ou du Lakehouse**, par exemple `nordis_es`. Un point d'accès Atlas désigne une seule base, parce que Fabric refuse de lire une base depuis une autre.

## 5. Déclarer le point d'accès dans Atlas

Dans l'écran **Connexions** › « Nouveau point d'accès » › plateforme **Microsoft Fabric**, renseignez :
- le serveur SQL ;
- la base ;
- le schéma (par exemple `finance`) ;
- l'entité (ou « Groupe ») ;
- l'ID d'application (client) ;
- l'ID de l'annuaire (locataire).

Puis cliquez sur « Se connecter avec Microsoft » : le navigateur s'ouvre, l'utilisateur se connecte, et le jeton est rangé dans le coffre local du poste.

## 6. Messages d'erreur fréquents

| Message | Cause | Que faire |
|---|---|---|
| AADSTS650052 (… lacks a service principal …) | Le principal Azure SQL Database manque | Étape 3 |
| AADSTS500113 (No reply address is registered) | La plateforme « Applications mobiles et de bureau » ou `http://localhost` manque | Étape 2.2 |
| AADSTS7000218 (client_assertion or client_secret) | « Autoriser les flux clients publics » est à Non | Étape 2.3 |
| AADSTS65001 (consent) | Consentement refusé ou réservé aux administrateurs | Étape 2.5 |
| AADSTS700016 (application not found) | ID d’application ou d’annuaire incorrect | Étape 2.6 |
| Le serveur ne répond pas sur le port 1433 | Pare-feu ou proxy de l'entreprise | Ouvrir le port 1433 sortant (étape 1) |
| Accès refusé à la base | Le compte n'a pas accès au workspace ou à l'élément | Donner au moins le rôle Viewer dans Fabric |

Ce guide a été validé le 9 décembre 2026 sur un espace Fabric réel, avec un Lakehouse.
