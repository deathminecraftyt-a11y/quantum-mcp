# Latence MCP Quantum — p50/p95 par commande (2026-12-20 soir)

Mesure live depuis la machine Muse via le connecteur authentifié (initialize une fois, puis tools/call). Lectures/local réel n=5, écritures en chemin de refus sans effet n=3 (approved=false ou arguments invalides : aucun envoi, aucune publication, aucun appairage). `search.pairing_start` non mesuré en exécution (effet réel : code d'appairage). Percentiles nearest-rank, petits échantillons : p95 = quasi-max, à lire comme ordre de grandeur. Rythme sous la limite 120 appels/min.

## Baseline (avant optimisation, commit 3b06a51)

| Commande | Type | n | p50 ms | p95 ms | min | max |
|---|---|---|---|---|---|---|
| ping | protocole | 5 | 919 | 1196 | 793 | 1196 |
| tools/list | protocole | 5 | 1024 | 1089 | 1000 | 1089 |
| resources/list | protocole | 5 | 887 | 1064 | 806 | 1064 |
| prompts/list | protocole | 5 | 817 | 890 | 764 | 890 |
| resources/read | protocole | 5 | 898 | 1120 | 809 | 1120 |
| prompts/get | protocole | 5 | 982 | 1078 | 838 | 1078 |
| hub.skills_search | lecture/local reel | 5 | 1004 | 1069 | 941 | 1069 |
| releases.latest | lecture/local reel | 5 | 1104 | 1143 | 949 | 1143 |
| releases.list | lecture/local reel | 5 | 944 | 1108 | 868 | 1108 |
| releases.download_link | lecture/local reel | 5 | 968 | 1046 | 848 | 1046 |
| chat.status | lecture/local reel | 5 | 11040 | 11152 | 2091 | 11152 |
| chat.models | lecture/local reel | 5 | 1002 | 1196 | 883 | 1196 |
| chat.models_list | lecture/local reel | 5 | 1283 | 1551 | 1122 | 1551 |
| chat.features | lecture/local reel | 5 | 997 | 1225 | 904 | 1225 |
| chat.conversations_list | lecture/local reel | 5 | 1137 | 1328 | 1059 | 1328 |
| chat.conversations_search | lecture/local reel | 5 | 1291 | 1457 | 1203 | 1457 |
| chat.conversation_read | lecture/local reel | 5 | 1072 | 1127 | 1046 | 1127 |
| wiki.status | lecture/local reel | 5 | 996 | 3588 | 909 | 3588 |
| wiki.search | lecture/local reel | 5 | 953 | 1035 | 895 | 1035 |
| wiki.page_read | lecture/local reel | 5 | 981 | 3618 | 904 | 3618 |
| wiki.spaces_list | lecture/local reel | 5 | 1009 | 1116 | 899 | 1116 |
| wiki.space_read | lecture/local reel | 5 | 1015 | 1296 | 950 | 1296 |
| wiki.draft_status | lecture/local reel | 5 | 1962 | 3233 | 1634 | 3233 |
| search.status | lecture/local reel | 5 | 1024 | 1040 | 965 | 1040 |
| search.capabilities | lecture/local reel | 5 | 1086 | 1263 | 995 | 1263 |
| search.device_status | lecture/local reel | 5 | 1099 | 1143 | 966 | 1143 |
| search.live_events | lecture/local reel | 5 | 1069 | 1092 | 1037 | 1092 |
| search.command_status | lecture/local reel | 5 | 1088 | 1112 | 1000 | 1112 |
| search.tabs_list | lecture/local reel | 5 | 1104 | 1116 | 1070 | 1116 |
| search.tab_read | lecture/local reel | 5 | 1077 | 1191 | 1057 | 1191 |
| search.tab_screenshot | lecture/local reel | 5 | 1109 | 1304 | 1050 | 1304 |
| search.page_search | lecture/local reel | 5 | 1064 | 1140 | 941 | 1140 |
| search.history_search | lecture/local reel | 5 | 1117 | 1201 | 1005 | 1201 |
| search.bookmarks_list | lecture/local reel | 5 | 1189 | 1214 | 1005 | 1214 |
| ecosystem.services | lecture/local reel | 5 | 986 | 1105 | 949 | 1105 |
| ecosystem.guide | lecture/local reel | 5 | 1185 | 1403 | 1098 | 1403 |
| ecosystem.parity | lecture/local reel | 5 | 1098 | 1102 | 1061 | 1102 |
| ecosystem.status | lecture/local reel | 5 | 1180 | 2542 | 1051 | 2542 |
| chat.message_draft | lecture/local reel | 5 | 1100 | 1197 | 923 | 1197 |
| wiki.draft_propose | lecture/local reel | 5 | 1094 | 1160 | 971 | 1160 |
| chat.conversation_create | refus sans effet | 3 | 916 | 935 | 893 | 935 |
| chat.conversation_rename | refus sans effet | 3 | 962 | 1068 | 926 | 1068 |
| chat.conversation_archive | refus sans effet | 3 | 1092 | 1239 | 1029 | 1239 |
| chat.message_send | refus sans effet | 3 | 919 | 1061 | 907 | 1061 |
| chat.image_generate | refus sans effet | 3 | 962 | 1193 | 905 | 1193 |
| chat.video_generate | refus sans effet | 3 | 1007 | 1210 | 916 | 1210 |
| wiki.article_publish | refus sans effet | 3 | 992 | 1036 | 888 | 1036 |
| wiki.draft_post | refus sans effet | 3 | 959 | 1003 | 950 | 1003 |
| wiki.comment_post | refus sans effet | 3 | 984 | 1275 | 936 | 1275 |
| wiki.favorite_add | refus sans effet | 3 | 1073 | 1104 | 935 | 1104 |
| wiki.favorite_remove | refus sans effet | 3 | 1085 | 1188 | 1000 | 1188 |
| wiki.link_start | refus sans effet | 3 | 1087 | 1121 | 1069 | 1121 |
| search.device_revoke | refus sans effet | 3 | 1029 | 1084 | 1028 | 1084 |
| search.session_control | refus sans effet | 3 | 1116 | 1173 | 1105 | 1173 |
| search.tab_open | refus sans effet | 3 | 1199 | 1300 | 1078 | 1300 |
| search.tab_navigate | refus sans effet | 3 | 1200 | 1238 | 1088 | 1238 |
| search.tab_close | refus sans effet | 3 | 1092 | 1274 | 1022 | 1274 |
| search.web_search | refus sans effet | 3 | 1084 | 1128 | 982 | 1128 |
| search.page_click | refus sans effet | 3 | 1113 | 1125 | 1064 | 1125 |
| search.page_type | refus sans effet | 3 | 987 | 1027 | 973 | 1027 |
| search.page_scroll | refus sans effet | 3 | 1200 | 1299 | 1032 | 1299 |
| search.bookmark_add | refus sans effet | 3 | 1104 | 1167 | 1017 | 1167 |
| search.bookmark_remove | refus sans effet | 3 | 990 | 998 | 912 | 998 |

Notes baseline : `chat.status` p50 11 040 ms = timeout santé 10 s pendant le réveil Render (plus tard /health direct 567–896 ms). `chat.conversation_read` = chemin NOT_FOUND (id de bench), pas une lecture réelle. `releases.download_link` et `chat.models_list` en isError sur les 5 appels (asset/modèles amont), latence du chemin d'erreur. Search = aucun appareil lié (device_not_linked / statut local).

## Décomposition de l'overhead

- Réseau VM -> Vercel seul : ~500–600 ms (well-known statique 496–594 ms, 401 sans auth 506–660 ms). C'est le plancher de toute commande depuis cette machine.
- ping authentifié p50 919 ms : ~400 ms de serveur/store au-dessus du réseau. Cause : 4 allers-retours Upstash REST séquentiels par requête (révocation, famille, 2 compteurs rate-limit).
- Commandes locales/statiques : p50 ~950–1 100 ms. Amont lents : wiki.draft_status 1 962 ms (Supabase), chat.conversations_search 1 291 ms (pont Chat), ecosystem.status 1 180 ms (checks amont), wiki.status/page_read p95 ~3 600 ms (Lovable).

## Optimisations appliquées (commit b3edd8c, CI verte, tests 318/318)

1. Lectures store auth en parallèle (révocation + famille).
2. Hits rate-limit en parallèle, verdicts dans le même ordre.
3. Cache amont par instance : releases GitHub 60 s, santé Chat 15 s (échec jamais en cache), ecosystem.status 30 s, wiki.space_read 60 s. Clé par fetchImpl (prod/tests séparés).
4. tools/list précalculé par jeu de scopes.
5. Tests de régression cache : server/test/latency-cache.test.js (3/3).

## Après optimisation (n=7, même machine, déploiement Vercel du commit)

| Commande | p50 avant | p50 après | p95 avant | p95 après |
|---|---|---|---|---|
| ping | 919 | 828 | 1196 | 948 |
| tools/list | 1024 | 1162 | 1089 | 1277 |
| hub.skills_search | 1004 | 895 | 1069 | 1137 |
| releases.latest | 1104 | 784 | 1143 | 1196 |
| chat.status | 11040 | 802 | 11152 | 982 |
| chat.models | 1002 | 821 | 1196 | 845 |
| wiki.draft_status | 1962 | 1690 | 3233 | 3311 |
| ecosystem.guide | 1185 | 900 | 1403 | 1203 |
| ecosystem.status | 1180 | 809 | 2542 | 2651 |
| search.status | 1024 | 849 | 1040 | 1108 |

Lecture honnête : gains p50 de ~10–30 % sur les commandes locales/cachées (ping 919->828, releases.latest 1104->784, ecosystem.status 1180->809, guide 1185->900). chat.status 11 040->802 combine réveil Render terminé + cache, pas que le code. tools/list n'a pas gagné (1024->1162, bruit + gros payload schémas). Le plancher réseau ~500 ms et wiki.draft_status (~1,7 s, Supabase + instances serverless froides) restent les limites. Pistes suivantes : pipeline Upstash en 1 requête, région Vercel/Upstash alignée, payload tools/list allégé, keep-warm Render.

