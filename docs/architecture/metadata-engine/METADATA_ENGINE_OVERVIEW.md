# Solvia Metadata Engine

## But

Le Metadata Engine stocke et valide les définitions logiques des objets, champs et relations d’un workspace. Il fournit un contrat de lecture stable aux autres moteurs. Il ne stocke pas les enregistrements métier et ne crée pas de tables dynamiques pour ces enregistrements.

## Structure

- `packages/metadata-engine` contient le modèle métier, les validations, les cas d’utilisation et le port de persistance.
- `packages/database` implémente le port avec TypeORM et PostgreSQL, les contraintes SQL et les migrations internes.
- `packages/rest` expose une surface REST versionnée de gestion des métadonnées.
- `apps/solvia-api` compose les modules NestJS et leurs dépendances.

Le domaine et les cas d’utilisation ne dépendent ni de NestJS, ni de TypeORM, ni de REST/GraphQL, ni de Redis. La base PostgreSQL est la seule source de vérité dans cette version.

## Frontières

Le moteur prend en charge les définitions, leur validation, leur version de concurrence, leur portée workspace et leurs règles de propriété système/personnalisée. Les futurs Record et Query Engines liront les définitions via les contrats du package.

Le Metadata Engine ne valide pas les autorisations utilisateur, n’exécute pas les requêtes sur les enregistrements, ne transforme pas les relations en clés physiques et ne migre pas les données réelles. Les règles d’autorisation seront appliquées à la frontière API à partir d’un principal authentifié.

## Choix de première version

- Modèle SQL normalisé : objets, champs et relations sont des lignes séparées. JSONB est réservé aux contraintes typées extensibles d’un champ.
- UUID interne stable pour chaque définition ; `universalId` optionnel pour les métadonnées système ; noms techniques et labels indépendants.
- Les métadonnées appartiennent à un workspace. La notion de tenant/organisation n’existe pas encore dans Solvia ; l’authentification devra résoudre le workspace autorisé et ne pas faire confiance à un ID fourni seul par le client.
- Les writes de chaque objet et de ses enfants utilisent des transactions et des verrous de ligne PostgreSQL. La version est incrémentée pour les modifications et permet de rejeter un `expectedVersion` obsolète.
- Pas de cache dans cette version. Les lectures groupées utilisent quelques requêtes bornées, pas un N+1.
- Pas d’événements externes avant l’existence d’un consommateur durable. Le choix futur recommandé est une outbox écrite dans la transaction métier.
- Il n’y a pas de statut draft/published dans cette première itération. Les définitions persistées sont la définition courante ; leur révision protège la concurrence, elle n’est pas une migration physique.

## Référence Twenty

L’audit local détaillé, les mécanismes observés, les avantages et les écarts décidés sont dans [TWENTY_METADATA_ENGINE_AUDIT.md](./TWENTY_METADATA_ENGINE_AUDIT.md). Solvia reprend le scoping workspace, les identifiants stables, les contraintes SQL, les validations avant écriture et les transactions. Elle n’importe pas la génération de tables, le graphe de side-effects applicatifs, le système de maps Redis ou les conventions CRM de Twenty.


## Limites et garanties de durcissement

Chaque objet est limité à 100 champs et 100 relations incidentes. Les valeurs JSON par défaut sont limitées à 16 Kio, 20 niveaux et 10 000 nœuds ; une énumération accepte au plus 100 valeurs de 255 caractères. Le repository vérifie les plafonds enfants sous verrou du parent. Les contraintes PostgreSQL protègent les références workspace et l’unicité des noms.

`version` est une révision optimiste courante, pas un historique. Le type d’un champ ne peut pas être changé. Les contraintes de champs et cardinalités de relation sont stockées comme métadonnées, sans application aux Records. Le sens des cardinalités et l’extrémité visée par `required` doivent être décidés avant que le Record Engine consomme ces valeurs.
