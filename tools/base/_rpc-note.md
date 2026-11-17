Base chain primitives added 2026-11-16.

Chosen from measured Bazaar demand, not intuition: a full sweep of the CDP
discovery index (33,435 unique resources) showed the paid demand concentrated
in primitive single-fact chain reads, and ranked topics by unique payers per
competing host:

  topic                payers  hosts  payers/host  median price
  total supply            538      5          108       $0.002
  nft metadata            350      7           50       $0.010
  nonce / account state   596     23           26       $0.010
  erc20 balance           869     28           31       $0.003
  erc20 transfers         659     26           25       $0.010
  gas                   1,546    161           10       $0.004   (saturated; we already ship one)
  price/quote           4,586    349           13       $0.008   (saturated; needs a market feed)

Every endpoint here is a plain eth_* call, which is the point: the 8 tools
retired the same day all died on indexer products (holder lists, address
history, chain stats) that no RPC node can serve. These cannot break that way.
