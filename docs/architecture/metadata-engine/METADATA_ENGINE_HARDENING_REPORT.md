# Rapport de durcissement du Metadata Engine

Date : 19 décembre 2026

## 1. Évaluation générale

L’audit confirme une bonne séparation domaine / API / persistance et des protections SQL substantielles sur les noms, les identifiants universels et les références workspace. Les corrections apportées renforcent les mises à jour concurrentes, bornent les entrées, ferment un risque de ciblage de base par le harnais de test et ajoutent des tests PostgreSQL reproduisant les courses et les scopes.

Aucun P0 n’a été confirmé. Le P1 confirmé dans le harnais PostgreSQL est corrigé. Aucun P0/P1 de sécurité ou d’intégrité ne reste bloqué dans le chemin d’application testé. L’absence de provider d’identité reste un blocage explicite avant exposition publique.

Le Metadata Engine convient actuellement comme catalogue versionné de définitions. Il ne constitue pas encore un contrat exécutable pour les Records : les cardinalités et règles de relation sont enregistrées mais non appliquées, les contraintes de champs ne valident aucune donnée réelle, et il n’existe pas d’historique de schéma.

## 2. Défauts confirmés

- **P2 — contrat des écritures enfant périmées :** `updateField` et `updateRelation` faisaient une lecture préliminaire et calculaient des valeurs fusionnées avant le verrou SQL. Le repository PostgreSQL vérifiait déjà `expectedVersion` sous verrou ; aucun write perdu SQL n’a été reproduit. Le service pouvait toutefois transmettre au port une validation calculée depuis un snapshot périmé. Il vérifie maintenant la version relue et le repository la revérifie sous verrou ; seul le patch explicite est appliqué.
- **P1 — sûreté des tests PostgreSQL :** le garde-fou précédent ne vérifiait que la présence de `test` dans le nom et le parser PostgreSQL permet un routage par `?host=`. Le helper exige maintenant une cible loopback exacte, une base dédiée exacte par opération et interdit les paramètres de routage. Le nettoyage d’intégration est conditionné à un workspace initialisé.
- **P2 — validation DATETIME :** `Date.parse` normalisait une date calendrier impossible. La date, l’heure et les secondes sont désormais vérifiées strictement.
- **P2 — universalId généré trop long :** un identifiant système pouvait dépasser `varchar(200)` après génération du suffixe d’un champ. Les IDs construits sont désormais validés avant persistance.
- **P2 — charges non bornées :** limites ajoutées au JSON, aux valeurs ENUM, aux labels/descriptions bruts et aux champs/relations par objet.
- **P2 — index doublon :** le DDL créait un index de champs non unique identique à l’index unique existant. Une nouvelle migration le retire sans modifier l’historique de la migration initiale. `EXPLAIN` confirme que l’index unique sert toujours les lectures de champs.
- **P2 — adresse transférée en mode local :** le garde ne se fie plus à une IP dérivée du proxy et rejette les en-têtes de forwarding dans le raccourci de développement.

Aucun défaut P0 n’a été confirmé. Les détails et le périmètre des points déjà protégés sont dans [l’audit de durcissement](./METADATA_ENGINE_HARDENING_AUDIT.md), [la revue sécurité](./METADATA_ENGINE_SECURITY_REVIEW.md) et [la revue d’intégrité](./METADATA_ENGINE_INTEGRITY_REVIEW.md).

## 3. Corrections et tests ajoutés

- Tests unitaires pour date impossible, JSON trop profond/trop volumineux, bornes ENUM et de description brute avant normalisation, universalId système généré et mise à jour périmée de champ/relation.
- Tests unitaires pour la sûreté d’URL PostgreSQL, y compris l’hôte surchargé en query string.
- Tests PostgreSQL d’isolation par UUID, de FK composites directes, de création champ dupliquée, de limites de champs/relations, de mises à jour concurrentes objet/champ/relation, de cardinalités déclarées, de self-relation, de relations réciproques, de courses de suppression et de cascade des champs d’un objet.
- Test HTTP que `X-Forwarded-For: 127.0.0.1` ne permet pas d’utiliser le scope de développement.

- Tests du garde-fou pour principal correspondant ou divergent, loopback en développement uniquement et échec fermé en production ; le test HTTP rejette aussi un en-tête `X-Forwarded-For` falsifié.

## 4. Résultats des validations

Toutes les commandes ci-dessous ont été exécutées avec Node.js 26.13.1 et Yarn 4.18.1. Les tâches Nx ont été lancées sans cache.

| Vérification | Résultat |
| --- | --- |
| `yarn install --immutable` | Réussi |
| Build Nx de tous les projets | 9/9 réussis |
| Lint et format Oxlint/Oxfmt | 9/9 réussis |
| Tests unitaires et d’intégration Nx | 12/12 tâches réussies ; 9 suites et 57 tests réussis |
| Tests PostgreSQL du repository et du garde-fou URL | 22/22 réussis sur PostgreSQL 17 local temporaire |
| Migration CLI TypeORM via `nx run database:migrate` | Réussie sur `solvia_metadata_migration_test` locale dédiée |
| Démarrage réel de l’API avec PostgreSQL actif et Redis désactivé | Réussi en `development` et `production` |
| REST `/health`, GraphQL Yoga et CRUD metadata REST | Tous vérifiés ; création/lecture/suppression REST réussies |
| Falsification `X-Forwarded-For: 127.0.0.1` et sélecteur development en production | Réponse 401 observée pour les deux |
| Graphe Nx | 9 projets, 0 cycle |
| `docker compose -f docker/docker-compose.yml config` | Configuration valide |
| Démarrage Docker | Non exécuté : le daemon Docker n’est pas disponible dans cet environnement |
| Benchmark PostgreSQL après durcissement | Exécuté ; résultats ajoutés à `METADATA_ENGINE_PERFORMANCE.md` |

Les tests PostgreSQL et le benchmark ont utilisé des bases au nom exact, distinctes et accessibles uniquement sur loopback. Le cluster temporaire PostgreSQL a été lancé localement car Docker ne pouvait pas démarrer. Redis n’a pas été lancé ; le Metadata Engine n’en dépend pas.

## 5. Problèmes non résolus et limites

- L’API ne fournit pas encore d’authentification. La garde de production échoue fermée sans `request.workspacePrincipal`, mais il faut brancher un provider et les politiques d’autorisation avant exposition.
- Aucun modèle Organization/Tenant/Platform n’existe ; seul `workspaceId` est persisté.
- Les quatre cardinalités, le côté couvert par `required` et le comportement de `onDelete` sur les futurs Records ne sont pas appliqués. Leur sémantique contractuelle doit précéder le Record Engine.
- `required`, `unique`, défauts et contraintes sont déclaratifs jusqu’à l’existence des Records. Il faudra les revalider lors des changements de schéma.
- `version` n’est pas un historique. Aucune publication, restauration ou révision immuable n’est disponible.
- PostgreSQL n’impose pas les limites applicatives de quantité ni toute la forme Zod des contraintes ; seul le repository est un chemin d’écriture supporté.
- La migration `down()` est volontairement non destructive et n’est pas réversible automatiquement.
- La taille totale du corps HTTP et le débit ne sont pas configurés explicitement par l’application ; une politique adaptée doit être choisie avant exposition publique.

## 6. Préparation au futur Record Engine

Le domaine des objets/champs, l’identité des définitions, l’isolation workspace, les révisions concurrentes et la frontière repository peuvent servir de dépendance au futur moteur. Le Record Engine devra toutefois attendre une décision formelle pour l’orientation/minimum/maximum des relations, et définir comment les modifications de `required`, `unique`, des types, des valeurs par défaut et des suppressions interagissent avec des données persistées. Il devra également décider s’il lit une révision courante ou des snapshots publiés. Ces changements ne sont pas simulés par le présent catalogue.
