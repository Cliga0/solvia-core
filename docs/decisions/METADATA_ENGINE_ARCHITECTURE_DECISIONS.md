# Décisions d’architecture — Metadata Engine

## ADR-001 — Définitions SQL normalisées

**Décision :** objets, champs et relations sont des entités/tables séparées. Les contraintes extensibles d’un champ sont stockées en JSONB validé.

**Raison :** les noms, types, associations, unicités et références sont fondamentaux et doivent bénéficier de contraintes SQL. Un document JSON global rendrait les collisions et FKs difficiles à protéger.

## ADR-002 — Un workspace comme scope de métadonnées initial

**Décision :** chaque lecture et écriture est scoped par `workspaceId`; pas de table tenant ou organisation avant l’existence de leur modèle.

**Raison :** aucun workspace n’existe encore dans Solvia. Le contrat laisse l’authentification future résoudre le workspace sans prétendre qu’un UUID fourni par le client autorise l’accès.

## ADR-003 — UUID interne plus universalId système

**Décision :** `id` est un UUID interne immuable. `universalId` est réservé aux définitions système.

**Raison :** le nom technique et le label peuvent évoluer sans casser les références. Les IDs custom n’ont pas besoin d’une clé globale distribuée avant qu’un mécanisme d’export/import existe.

## ADR-004 — Relation explicite

**Décision :** enregistrer chaque relation dans sa propre table, avec source, cible, noms et cardinalité.

**Raison :** Twenty représente les relations avec des champs appariés et leurs settings, ce qui sert son runtime et ses clés physiques. Solvia n’a pas de Record Engine ; un concept explicite laisse à ce moteur le choix futur de la représentation.

## ADR-005 — Transaction PostgreSQL par mutation d’agrégat

**Décision :** écrire l’objet et ses champs initiaux ensemble ; verrouiller l’objet avant les mutations de ses enfants ; appliquer les versions attendues et s’appuyer aussi sur les contraintes SQL.

**Raison :** cela ferme les courses de nom et les écrasements concurrents sans introduire un service de lock distribué.

## ADR-006 — Pas de Redis cache ni d’événement externe maintenant

**Décision :** lire PostgreSQL directement et ne pas émettre d’événement durable avant l’existence d’un consommateur.

**Raison :** l’invalidation multi-instance est un coût réel. Les lectures groupées et indexées répondent au besoin actuel. Lorsqu’un consommateur fiable existera, l’outbox sera écrite dans la transaction.

## ADR-007 — Révision sans draft/publication

**Décision :** une version optimiste par objet, champ et relation, sans snapshots ni workflow de publication.

**Raison :** aucun moteur de données ne consomme encore plusieurs versions de schéma. La révision protège les modifications concurrentes ; le draft/publish sera décidé avec les migrations physiques et leur rollback.

## ADR-008 — REST comme surface initiale

**Décision :** exposer des opérations REST versionnées et ne pas ajouter de génération GraphQL dynamique.

**Raison :** l’API actuelle est statique et le contrat REST permet de tester clairement les cas d’utilisation sans coupler le domaine à un schéma généré.


## ADR-009 — Reporter la sémantique exécutable des relations

**Décision :** conserver la cardinalité et `required` comme déclarations tant qu’un contrat du Record Engine ne définit pas le sens des extrémités et leurs règles de participation. Ne pas déduire de contraintes sur les Records depuis les seules étiquettes d’énumération.

**Raison :** le moteur actuel ne possède ni enregistrements, ni clés étrangères, ni tables de jonction. Il sait stocker les quatre valeurs de cardinalité, sans appliquer leur sens. N’ajouter des minimums/maximums par extrémité que si la spécification du Record Engine l’exige.

## ADR-010 — Borner et isoler les tests metadata

**Décision :** limiter la taille des métadonnées imbriquées et le nombre d’enfants par objet. Les tests d’intégration et benchmarks utilisent des bases PostgreSQL locales distinctes, aux noms exacts, et refusent les paramètres d’URL qui redirigent la connexion.

**Raison :** ces limites bornent les lectures et validations, sérialisent le contrôle des plafonds sur la ligne parent et empêchent une commande de test d’envoyer ses migrations vers une base distante ou de développement.

## ADR-011 — Supprimer uniquement l’index doublon des champs

**Décision :** supprimer `idx_solvia_metadata_field_workspace_object` par migration vers l’avant et conserver l’index unique portant les mêmes colonnes. Garder les index dédiés des relations source et cible.

**Raison :** avant le nettoyage, `EXPLAIN` choisissait l’index de lecture des champs ; après le nettoyage, il choisit l’index unique équivalent. Pour les relations incidentes, le plan combine les index source et cible avec `BitmapOr` ; les supprimer enlèverait un chemin d’accès mesuré.
