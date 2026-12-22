# Performances et cache

## Référence Twenty

Twenty construit des maps plates spécifiques à chaque workspace. Le chargement de lignes est regroupé par entité avec `WorkspaceCacheRowsBatchLoader`, puis projeté en maps typées. Le cache combine un `Map` local borné et à TTL court, un memoizer de promesses, Redis pour partager données et hashes, ainsi que des scripts Lua qui vérifient le hash avant publication. Les mutations invalident des clés ciblées, recalculent les dérivées et incrémentent la version du workspace lorsqu’un changement affecte le schéma.

Cette organisation sert de nombreux lecteurs dynamiques et plusieurs instances. Elle apporte un coût d’invalidation, d’encodage et de coordination qui n’est pas justifié pour le catalogue initial de Solvia.

## Solvia v1

- Aucun cache en mémoire ou Redis ; chaque lecture est fraîche depuis PostgreSQL.
- Chargement de détail en trois collections au plus (objet, champs, relations) plutôt qu’un N+1.
- Chargement groupé des champs et relations d’une page d’objets par requête `IN`.
- Pagination avec limite maximale et index workspace/ID.
- Transactions de mutation courtes, verrouillées au niveau de l’objet parent.

## Mesures

Le benchmark a été exécuté sous Node.js 26.13.1 contre un cluster PostgreSQL 17 temporaire sur la même machine. Le jeu contenait 50 objets, 250 champs et 25 relations. Les valeurs sont des temps de bout en bout du repository local ; elles ne représentent pas une cible de production ni une charge concurrente réaliste.

| Scénario | Échantillons | p50 (ms) | p95 (ms) |
| --- | ---: | ---: | ---: |
| Lecture d’un objet avec champs et relations | 40 | 1.977 | 2.885 |
| Page de 25 objets avec enfants | 30 | 4.184 | 7.981 |
| Champs d’un objet | 40 | 1.192 | 1.755 |
| Relations d’un objet | 40 | 1.167 | 1.854 |
| Lecture répétée sans cache applicatif | 100 | 1.494 | 2.233 |
| Création d’un champ dans une transaction | 20 | 2.009 | 4.044 |

Le cluster a été supprimé après la mesure. Ces résultats établissent une base locale initiale ; ils ne justifient pas encore l’ajout d’un cache local ou Redis. Rejouer `corepack yarn db:metadata:benchmark` sur un environnement dédié avant toute comparaison ou décision de capacité.


## Mesure après durcissement, avant suppression de l’index doublon (2026-12-19)

Le benchmark a été rejoué avec Node.js 26.13.1 et PostgreSQL 17 temporaire, dans une base distincte `solvia_metadata_benchmark_test`. Le jeu reste de 50 objets, 250 champs initiaux et 25 relations ; les scénarios et nombres d’échantillons sont identiques à la mesure précédente. Ces temps locaux ne sont pas des SLO et la comparaison n’a pas été faite sous charge concurrente.

| Scénario | Échantillons | p50 (ms) | p95 (ms) |
| --- | ---: | ---: | ---: |
| Lecture d’un objet avec champs et relations | 40 | 1.948 | 2.710 |
| Page de 25 objets avec enfants | 30 | 4.264 | 7.229 |
| Champs d'un objet | 40 | 1.746 | 2.958 |
| Relations d'un objet | 40 | 1.402 | 2.390 |
| Lecture répétée sans cache applicatif | 100 | 1.877 | 2.984 |
| Création d’un champ dans une transaction | 20 | 2.866 | 4.024 |

La création de champ ajoute maintenant un comptage sous verrou pour respecter le plafond de 100 ; le p50 observé passe de 2,009 à 2,866 ms (+0,857 ms, environ 43 %), tandis que le p95 reste proche (4,044 à 4,024 ms). Cette mesure seule ne justifie ni cache ni compteur dénormalisé. Les autres variations restent compatibles avec le bruit d’un benchmark local. Le comptage des relations pour leur plafond n’est pas couvert par ces six scénarios ; le test PostgreSQL de 100 relations s’exécute en environ 0,8 s pour 100 créations locales.

## Plans SQL après le nettoyage des index

Aucun cache Redis ni mémoïsation n’a été ajoutée. Avant la migration, un jeu synthétique de 20 000 objets (1 000 dans le workspace cible), 1 000 champs et 5 000 relations a été inséré dans une transaction puis annulé. `EXPLAIN (ANALYZE, BUFFERS)` a observé les chemins suivants :

- Page d’objets workspace/ID : `Index Only Scan` avec `uq_solvia_metadata_object_workspace_id_id`.
- Champs par workspace/objet : `Index Scan` avec l’index dédié des champs, doublon à l’époque.
- Relations incidentes : `BitmapOr` combinant `idx_solvia_metadata_relation_workspace_source` et `idx_solvia_metadata_relation_workspace_target`.

Après la migration de suppression, le même test choisit `uq_solvia_metadata_field_workspace_object_name` pour la lecture des champs. Les deux index relationnels dédiés restent utilisés par `BitmapOr` ; ils n’ont donc pas été retirés.

Deux re-mesures après la migration ont varié notablement sur la même machine : les p50 observés étaient de 1,748 à 2,315 ms pour un objet, 3,720 à 4,991 ms pour une page, 0,908 à 2,096 ms pour les champs, 1,314 à 1,419 ms pour les relations, 1,425 à 1,834 ms pour la lecture répétée et 2,163 à 4,248 ms pour la création de champ. Cette dispersion ne permet pas de conclure à une amélioration de latence due à la suppression d’index. Le résultat établi est la suppression d’un index doublon et la conservation du chemin de lecture via l’index unique ; la capacité doit être mesurée sous charge contrôlée.
