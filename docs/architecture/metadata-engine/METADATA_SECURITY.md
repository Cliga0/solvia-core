# Sécurité et isolation

## Workspace et tenant

Toutes les tables et méthodes repository exigent un `workspaceId`; les clés uniques et FKs incluent ce scope. Les relations inter-workspaces sont interdites par les contraintes SQL. Solvia n’a pas encore de modèle d’organisation/tenant. Le workspace devra être dérivé d’un principal authentifié par le futur moteur d’autorisation, pas cru parce qu’un client fournit un UUID.

La garde API accepte le workspace du principal attaché par un middleware d’authentification de confiance. En mode développement uniquement, un sélecteur explicite de workspace facilite les tests locaux. En production, une requête sans principal authentifié échoue fermée. Le garde de workspace n’accorde aucune permission métier : l’autorisation objet/champ reste une responsabilité séparée.

## Système et personnalisé

Les routes CRUD créent exclusivement des définitions `custom`. Les clés universelles système et l’origine système sont réservées aux providers internes. Les services refusent les modifications et suppressions d’éléments système dans le chemin utilisateur.

## Validation

Les noms techniques ont une grammaire stricte. Les types et contraintes sont validés avant stockage ; les JSONB acceptés sont des structures de contraintes connues, pas des scripts exécutables. Les paramètres SQL passent par TypeORM/paramètres typés. Les erreurs ne renvoient pas le SQL ou les URL de connexion.

## Limites

Le dépôt ne contient pas encore de provider d’authentification ou de moteur d’autorisations. Le chemin de développement est un outil local, et l’API metadata n’est pas prête à être publiée comme API multi-tenant. Avant toute exposition, l’application doit fournir un principal de workspace de confiance et brancher les politiques d’accès.


## Vérifications de durcissement

Le garde de développement se limite à la connexion socket loopback et refuse les en-têtes `Forwarded`, `X-Forwarded-For` et `X-Real-IP`. Ce mécanisme n’est pas une authentification et ne doit pas être utilisé derrière un proxy public. La production exige un principal workspace fourni par une couche d’identité de confiance.

Les intégrations PostgreSQL et le benchmark vérifient une base locale au nom exact propre à l’opération et refusent les paramètres d’URL qui peuvent modifier l’hôte de connexion. Les tests de scope utilisent des UUID étrangers réels et confirment aussi les refus par FK composite au niveau SQL.
