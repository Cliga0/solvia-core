# Revue critique de l’architecture des enregistrements de Twenty

## A. Décisions fortes à conserver ou adapter

1. **Un chemin d’exécution commun derrière plusieurs API.** REST et GraphQL appellent les mêmes services Common Query Runner. Cela réduit les divergences de validation, permission et mutations. Solvia devrait partager les cas d’utilisation et garder les adaptateurs REST/GraphQL minces.
2. **Les métadonnées pilotent le schéma et l’exécution.** `buildWorkspaceTableShape`, le parser commun et les générateurs de migration partagent une représentation aplatie. Une forme runtime cacheable permet de ne pas reconstruire le modèle à chaque ligne.
3. **SQL typé et FK pour les relations simples.** Les vrais types PostgreSQL et une FK MANY_TO_ONE renforcent le stockage plus qu’une convention JSON non vérifiée.
4. **Sécurité appliquée dans le dépôt et le SQL.** Les permissions de record/champ et les conditions de lecture sont injectées au-delà du filtrage UI. Les mutations sans filtre sont interdites et la mutation ne réutilise pas aveuglément un join relationnel de sélection.
5. **Pagination stable et contrôle de coût.** Le départage ID, limit+1, les limites d’imbrication/collections et les protections contre les joins to-many erronés sont des précautions utiles pour une API dynamique.
6. **Migrations décrites comme des actions.** La production d’un plan d’action permet des contrôles, mesures, rollback et opérations différées, plutôt qu’un DDL caché dans une modification de métadonnées.

Ces constats se vérifient surtout dans `CommonBaseQueryRunnerService`, `CommonFindManyQueryRunnerService`, `WorkspaceRepository`, `WorkspaceSelectQueryBuilder`, `WorkspaceMigrationRunnerService` et `generate-column-definitions.util.ts`.

## B. Limites techniques observées

1. **Le runner commun est une orchestration fortement intégrée à Nest et aux services applicatifs.** La logique partagée évite la duplication, mais la construction du contexte mêle métadonnées, permissions, cache, feature flags, métriques, hooks et ORM. Solvia doit préserver le partage sans concentrer ces politiques dans un service monolithique.
2. **Après-commit n’équivaut pas à outbox durable.** `WorkspaceDataSource.transaction` place des callbacks en mémoire après le commit; les erreurs sont journalisées après que la base est déjà commise. Si le processus tombe entre commit et exécution du callback, ce chemin ne prouve pas une livraison durable. Les queues et event logs ajoutent des traitements, mais les sources consultées ne démontrent pas un outbox atomique général.
3. **Le contrôle de concurrence des records n’est pas un contrat universel expectedVersion.** Le Metadata Engine de Solvia ne doit pas déduire des protections des définitions qu’elles existent pour les données métier de Twenty. Pour Solvia, le record doit avoir une stratégie explicite de version/ETag.
4. **Cardinalités de relation relativement étroites.** L’enum classique expose uniquement M:1 et 1:M. 1:1 et N:N dépendent de conventions/objets de jonction; polymorphisme utilise une voie différente. La plateforme ne fournit donc pas un contrat relationnel générique complet directement dans ce type.
5. **Les changements de modèle peuvent être DDL et verrouillants.** Le timeout et les opérations différées sont des défenses, pas la preuve de migrations sans interruption. Le coût de tables/colonnes/index par objet doit être suivi.
6. **Toutes les requêtes dynamiques ne sont pas permises.** Le rejet des filtres/tris to-many limite le langage de requête pour garder pagination correcte. C’est une limitation explicite et préférable à un résultat faux; Solvia devra définir ses propres capacités et erreurs.

## C. Choix propres à Twenty qui ne doivent pas être imposés

- Les tables isolées par schéma workspace et les noms des objets standard viennent de son modèle d’application. Ils répondent à des besoins de produit et d’isolation spécifiques; ils ne déterminent pas à eux seuls la meilleure stratégie de stockage de Solvia.
- Les champs composites, formules, colonnes de position, vues, records privés et API auto-générée correspondent aux fonctionnalités de Twenty. Solvia ne doit pas adopter ces concepts tant qu’un cas universel ne le justifie pas.
- Le comportement morph relationnel de Twenty n’est pas un argument pour laisser des références sans union de types et sans garantie de cible dans le moteur générique.
- La présence de GraphQL dynamique ne rend pas GraphQL obligatoire au cœur du futur moteur. Le domaine Solvia doit rester indépendant de NestJS, de REST et GraphQL.

## D. Opportunités concrètes pour Solvia

1. Fournir un contrat versionné de snapshot de schéma pour les use cases, avec cohérence d’ensemble entre objet, champs et relations.
2. Introduire une validation de query AST typé avec budget de profondeur, nombre d’éléments, relations, filtres, tri, coût estimé et projection.
3. Garder les opérations d’écriture atomiques avec contrôle concurrentiel compare-and-swap et outbox écrite dans la même transaction.
4. Pour les relations, enregistrer une définition logique et ses endpoints; générer FK/unique/junction depuis cardinalités formelles. Faire l’objet associatif explicite lorsque le lien a un cycle de vie ou des attributs.
5. Faire planifier et approuver les migrations de métadonnées avec inspection de compatibilité des records existants, backfill, validation, publication et rollback documenté.
6. Décider l’isolation physique à partir de tests de volume de tables, partitions, tenants et opérations de maintenance, et vérifier systématiquement le scope en application et base.

## Réserve de portée

Cette revue compare des implémentations, pas des résultats de charge observés. Aucun benchmark Twenty n’a été exécuté pour cette étude et aucune affirmation de latence ou de capacité maximale n’est faite. Les mécanismes listés sont ceux vérifiés dans le checkout au commit déclaré dans `TWENTY_RECORD_ENGINE_MAP.md`.

## Recherche et champs système

Le TS_VECTOR et le GIN sont des choix concrets à reprendre seulement pour une surface de recherche plein texte déterminée; ils ne rendent pas tous les champs recherchables automatiquement. L’effet de création d’objet personnalisé provisionne explicitement les champs système et search vector via deux handlers de métadonnées. Le traitement `createdBy` observé est lié au chemin upsert. Solvia doit définir ses valeurs système par use case et interdire explicitement les écritures client sur les champs réservés, plutôt que supposer une convention de base de données implicite.

## Lecture des tests existants

Les tests `packages/twenty-server/src/engine/twenty-orm/query-builder/__tests__/workspace-select-query-builder-relation-where.spec.ts` et `packages/twenty-server/src/engine/twenty-orm/query-builder/__tests__/workspace-select-query-builder-row-access.spec.ts` donnent une preuve unitaire ciblée des clauses SQL générées et de la conservation de contraintes de lignes; `packages/twenty-server/src/engine/twenty-orm/repository/__tests__/workspace-repository.spec.ts` couvre plusieurs formes d’écriture et d’événements; `packages/twenty-server/src/engine/workspace-manager/workspace-migration/workspace-migration-runner/utils/__tests__/generate-column-definitions.util.spec.ts` teste les définitions de colonnes. Ils ne remplacent pas une campagne d’intégration PostgreSQL sur migrations, locks et concurrence réelle. Les tests ont été lus, pas lancés.
